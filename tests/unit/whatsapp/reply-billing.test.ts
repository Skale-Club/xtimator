import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  plan: vi.fn(),
  hold: vi.fn(),
  rpc: vi.fn(),
}))

vi.mock('@/lib/billing/plan-features', () => ({ getWhatsAppPlan: mocks.plan }))
vi.mock('@/lib/supabase/service', () => ({
  requireServiceClient: () => ({
    rpc: mocks.rpc,
    from: () => {
      const query = { eq: () => query, select: () => query, maybeSingle: mocks.hold }
      return query
    },
  }),
}))

import { admitWhatsAppReply, beginWhatsAppReplySend, withWhatsAppReplyScope } from '@/lib/whatsapp/reply-billing'

const request = { companyId: 'company', phone: '+12025550133', key: 'batch-1' }

describe('WhatsApp reply admission and sending', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.hold.mockResolvedValue({ data: null, error: null })
    mocks.plan.mockResolvedValue({ allowed: true, signupOnly: true, metered: true, messageCredits: 1 })
    mocks.rpc.mockImplementation(async (name: string) => name === 'reserve_whatsapp_reply_credits'
      ? { data: 'held', error: null }
      : { data: [{ send_now: true }], error: null })
  })

  it('rejects a missing plan or insufficient introductory credits before a send', async () => {
    mocks.plan.mockResolvedValueOnce({ allowed: false })
    await expect(admitWhatsAppReply(request)).resolves.toEqual({ state: 'plan' })
    expect(mocks.rpc).not.toHaveBeenCalled()
    mocks.rpc.mockResolvedValueOnce({ data: 'credits' })
    await expect(admitWhatsAppReply(request, 40)).resolves.toEqual({ state: 'credits' })
    expect(mocks.rpc).toHaveBeenCalledWith('reserve_whatsapp_reply_credits',
      expect.objectContaining({ p_credits: 1, p_minimum: 40, p_signup_only: true }))
  })

  it('uses the frozen reservation when an accepted run depletes signup credits', async () => {
    mocks.hold.mockResolvedValue({
      data: { credits: 2, signup_only: true, state: 'held', expires_at: new Date(Date.now() + 10_000).toISOString() },
    })
    const admission = await admitWhatsAppReply(request)
    if (admission.state !== 'accepted') throw new Error('Expected previously admitted run')
    const send = await withWhatsAppReplyScope(admission.scope, () => beginWhatsAppReplySend(request.companyId, request.phone))
    expect(send.state).toBe('send')
    expect(mocks.plan).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledWith('reserve_whatsapp_reply_credits',
      expect.objectContaining({ p_credits: 2, p_signup_only: true }))
  })

  it('reuses an accepted provider ID on retry and assigns a separate hold to the next reply', async () => {
    const admission = await admitWhatsAppReply(request)
    if (admission.state !== 'accepted') throw new Error('Expected admission')
    const getSend = () => beginWhatsAppReplySend(request.companyId, request.phone)
    const [first, second] = await withWhatsAppReplyScope(admission.scope, async () => [await getSend(), await getSend()])
    expect(first).toMatchObject({ state: 'send' })
    expect(second).toMatchObject({ state: 'send' })
    expect(first).not.toEqual(second)
    mocks.rpc.mockImplementation(async (name: string) => name === 'begin_whatsapp_reply_send'
      ? { data: [{ send_now: false, provider_message_id: 'wamid.known' }] }
      : { data: 'accepted' })
    await expect(withWhatsAppReplyScope(admission.scope, getSend)).resolves.toEqual({ state: 'blocked', wamid: 'wamid.known' })
    expect(mocks.rpc).toHaveBeenLastCalledWith('begin_whatsapp_reply_send', { p_id: 'id' in first ? first.id : null })
  })

  it('reserves messaging credits for BYOK without requiring platform AI credits', async () => {
    mocks.plan.mockResolvedValueOnce({ allowed: true, metered: true, signupOnly: false, messageCredits: 1, byok: true })
    await expect(admitWhatsAppReply(request, 150)).resolves.toMatchObject({ state: 'accepted' })
    expect(mocks.rpc).toHaveBeenCalledWith('reserve_whatsapp_reply_credits',
      expect.objectContaining({ p_credits: 1, p_minimum: 0 }))
  })
})
