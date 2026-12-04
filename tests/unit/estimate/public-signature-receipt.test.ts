import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/estimate/signature-receipt', () => ({ signatureReceiptDeliveryEnabled: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ requireServiceClient: vi.fn() }))

import { readPublicSignatureReceiptStatus } from '@/lib/estimate/public-signature-receipt'
import { signatureReceiptDeliveryEnabled } from '@/lib/estimate/signature-receipt'
import { requireServiceClient } from '@/lib/supabase/service'

const scope = { kind: 'change_order', documentId: 'document-1', companyId: 'company-1' } as const

function query(data: unknown, error: unknown = null) {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  }
  const from = vi.fn().mockReturnValue(chain)
  vi.mocked(requireServiceClient).mockReturnValue({ from } as unknown as ReturnType<typeof requireServiceClient>)
  return { ...chain, from }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(signatureReceiptDeliveryEnabled).mockReturnValue(true)
})

describe('public signature receipt status', () => {
  it('scopes the read and exposes only the mapped status', async () => {
    const { from, select, eq } = query({
      state: 'sent',
      provider_message_id: 'private-provider-id',
      recipient: 'signer@example.com',
      last_issue: 'internal',
    })

    expect(await readPublicSignatureReceiptStatus(scope)).toBe('provider_accepted')
    expect(from).toHaveBeenCalledWith('signature_receipt_outbox')
    expect(select).toHaveBeenCalledWith('state, provider_message_id')
    expect(eq.mock.calls).toEqual([
      ['kind', 'change_order'], ['document_id', 'document-1'], ['company_id', 'company-1'],
    ])
  })

  it.each([
    [{ state: 'pending' }, 'pending'],
    [{ state: 'skipped' }, 'unavailable'],
    [{ state: 'failed' }, 'unavailable'],
    [{ state: 'sent', provider_message_id: null }, 'unavailable'],
    [{ state: 'sent', provider_message_id: '  ' }, 'unavailable'],
    [null, null],
  ])('maps %j to %s', async (row, status) => {
    query(row)
    expect(await readPublicSignatureReceiptStatus(scope)).toBe(status)
  })

  it('omits delivery details when the read fails', async () => {
    const { maybeSingle } = query({ state: 'pending' }, 'private diagnostic')
    expect(await readPublicSignatureReceiptStatus(scope)).toBeNull()
    maybeSingle.mockRejectedValue(new Error('unavailable'))
    expect(await readPublicSignatureReceiptStatus(scope)).toBeNull()
  })

  it('skips the outbox query with outbound delivery disabled', async () => {
    vi.mocked(signatureReceiptDeliveryEnabled).mockReturnValue(false)
    expect(await readPublicSignatureReceiptStatus(scope)).toBeNull()
    expect(requireServiceClient).not.toHaveBeenCalled()
  })
})
