import { beforeEach, describe, expect, it, vi } from 'vitest'

const { send, notifyOps, getKey, read, reserve, save } = vi.hoisted(() => ({
  send: vi.fn(),
  notifyOps: vi.fn(),
  getKey: vi.fn(),
  read: vi.fn(),
  reserve: vi.fn(),
  save: vi.fn(),
}))

vi.mock('resend', () => ({ Resend: class { emails = { send } } }))
vi.mock('@/lib/platform-config', () => ({ getIntegrationKey: getKey }))
vi.mock('@/lib/observability/ops-alert', () => ({ notifyOps }))
vi.mock('@/lib/supabase/service', () => ({
  requireServiceClient: () => ({
    from: () => ({
      select: () => ({
        eq: (_: string, deliveryKey: string) => ({
          eq: () => ({ maybeSingle: () => read(deliveryKey) }),
        }),
      }),
      upsert: reserve,
      update: (values: object) => ({
        eq: (_: string, deliveryKey: string) => ({
          eq: () => ({ is: () => save(deliveryKey, values) }),
        }),
      }),
    }),
  }),
}))

import { deliverPaymentReceipt } from '@/lib/email/payment-receipt-delivery'

type Row = { payload_hash: string; requested_at: string; sent_at: string | null }
const rows = new Map<string, Row>()
const payment = { companyId: 'company-test', paymentKey: 'test/acct_1/invoice/in_123' }
const owner = { ...payment, recipient: 'business' as const }
const customer = { ...payment, recipient: 'customer' as const }
const email = { from: 'from@example.test', to: 'to@example.test', subject: 'Payment', text: 'Paid' }
const resendIds = new Set<string>()

beforeEach(() => {
  vi.resetAllMocks()
  rows.clear()
  resendIds.clear()
  getKey.mockResolvedValue('test-resend-key')
  read.mockImplementation((id: string) => ({ data: rows.get(id) ?? null, error: null }))
  reserve.mockImplementation(({ delivery_key, payload_hash }) => {
    if (!rows.has(delivery_key)) rows.set(delivery_key, { payload_hash, requested_at: new Date().toISOString(), sent_at: null })
    return { error: null }
  })
  save.mockImplementation((id: string, changes: object) => {
    Object.assign(rows.get(id)!, changes)
    return { error: null }
  })
  send.mockImplementation((_message, options) => {
    resendIds.add(options.idempotencyKey)
    return { data: { id: options.idempotencyKey }, error: null }
  })
})

describe('Connect payment receipt delivery', () => {
  it('recovers the unfinished recipient with the same Resend key after the provider response was lost', async () => {
    send.mockImplementationOnce((_message, options) => {
      resendIds.add(options.idempotencyKey)
      throw new Error('Lost response')
    })
    await expect(deliverPaymentReceipt(owner, email)).rejects.toThrow('Lost response')
    await deliverPaymentReceipt(customer, email)

    await deliverPaymentReceipt(owner, email)
    await deliverPaymentReceipt(customer, email)

    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[0]).toEqual(send.mock.calls[2])
    expect(resendIds.size).toBe(2)
    expect([...rows.values()].every((row) => row.sent_at)).toBe(true)
  })

  it('recovers when Resend accepted the message before the database write failed', async () => {
    save.mockResolvedValueOnce({ error: { message: 'Database unavailable' } })
    await expect(deliverPaymentReceipt(owner, email)).rejects.toThrow('Could not record')
    await deliverPaymentReceipt(owner, email)
    expect(send).toHaveBeenCalledTimes(2)
    expect(resendIds.size).toBe(1)
  })

  it.each(['expired', 'changed recipient', 'changed provider credential'])('holds a %s unresolved delivery for verification', async (reason) => {
    send.mockResolvedValueOnce({ data: null, error: { name: 'provider_error' } })
    await expect(deliverPaymentReceipt(owner, email)).rejects.toThrow('did not confirm')
    if (reason === 'expired') {
      const [row] = rows.values()
      row.requested_at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    }
    if (reason === 'changed provider credential') getKey.mockResolvedValue('new-test-resend-key')
    await deliverPaymentReceipt(owner, reason === 'changed recipient' ? { ...email, to: 'new@example.test' } : email)

    expect(send).toHaveBeenCalledTimes(1)
    expect(notifyOps).toHaveBeenCalledWith(expect.objectContaining({ kind: 'payment_receipt_needs_verification' }))
  })

  it('requires durable progress before contacting Resend', async () => {
    reserve.mockResolvedValueOnce({ error: { message: 'Database unavailable' } })
    await expect(deliverPaymentReceipt(owner, email)).rejects.toThrow('Could not reserve')
    expect(send).not.toHaveBeenCalled()
  })
})
