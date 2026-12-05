import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sendEstimateReply } from '@/lib/whatsapp/estimate-reply'

const send = vi.hoisted(() => vi.fn())
vi.mock('@/lib/whatsapp/client', () => ({
  sendWhatsAppMessage: send,
  isExplicitWhatsAppSendRejection: (value: Error) => value.message === 'Rejected by Meta',
}))

const request = {
  companyId: 'company', projectId: 'project', ownerPhone: '+15555550123',
  attemptId: 'attempt', body: 'Review the estimate',
}

function database() {
  let row: Record<string, unknown> | null = null
  function query<T>(run: (filters: Record<string, unknown>) => T) {
    const filters: Record<string, unknown> = {}
    const builder = {
      eq: (key: string, value: unknown) => {
        filters[key] = value
        return builder
      },
      maybeSingle: () => Promise.resolve(run(filters)),
      then: (resolve: (value: T) => unknown) => Promise.resolve(run(filters)).then(resolve),
    }
    return builder
  }
  const matches = (filters: Record<string, unknown>) =>
    row && Object.entries(filters).every(([key, value]) => row?.[key] === value)
  const client = {
    from: () => ({
      insert: async (value: Record<string, unknown>) => {
        if (row) return { error: { code: '23505' } }
        row = value
        return { error: null }
      },
      update: (value: Record<string, unknown>) => query(filters => {
        if (matches(filters)) row = { ...row, ...value }
        return { error: null }
      }),
      delete: () => query(filters => {
        if (matches(filters)) row = null
        return { error: null }
      }),
      select: () => query(filters => ({ data: matches(filters) ? row : null, error: null })),
    }),
  }
  return { svc: client as unknown as SupabaseClient, getRow: () => row }
}

beforeEach(() => send.mockReset())

describe('estimate reply reservation', () => {
  it('releases a known rejection, recovers the accepted ID and never confirms another body', async () => {
    const { svc } = database()
    send.mockRejectedValueOnce(new Error('Rejected by Meta')).mockResolvedValue('wamid.accepted')
    await expect(sendEstimateReply(svc, request)).rejects.toThrow('Rejected by Meta')
    await expect(sendEstimateReply(svc, request)).resolves.toBe('wamid.accepted')
    await expect(sendEstimateReply(svc, request)).resolves.toBe('wamid.accepted')
    await expect(sendEstimateReply(svc, { ...request, body: 'Another price' })).resolves.toBeNull()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[2]).toEqual({ companyId: 'company', purpose: 'bot_reply', billable: true })
  })

  it('keeps a nonbillable failure notice reserved once across repeated delivery attempts', async () => {
    const { svc } = database()
    const notice = { ...request, body: 'Please try again', billable: false }
    send.mockResolvedValue('wamid.notice')
    await expect(sendEstimateReply(svc, notice)).resolves.toBe('wamid.notice')
    await expect(sendEstimateReply(svc, notice)).resolves.toBe('wamid.notice')
    expect(send).toHaveBeenCalledExactlyOnceWith(request.ownerPhone, { type: 'text', text: { body: notice.body } }, {
      companyId: 'company', purpose: 'ops', billable: false,
    })
  })

  it('holds an ambiguous send for review and does not call Meta again', async () => {
    const { svc, getRow } = database()
    send.mockRejectedValueOnce(new Error('Transport timeout'))
    await expect(sendEstimateReply(svc, request)).resolves.toBeNull()
    expect(getRow()?.status).toBe('unverified')
    await expect(sendEstimateReply(svc, request)).resolves.toBeNull()
    expect(send).toHaveBeenCalledOnce()
  })
})
