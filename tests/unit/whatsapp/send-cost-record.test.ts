import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { makeFakeDb } from '../billing/messaging-fake-db'

/**
 * Phase 2b - sendWhatsAppMessage returns the Meta message id (wamid) and records
 * a messaging_cost_events row (status 'sent', cost unknown until Meta's delivered
 * webhook) with the caller's attribution. Recording never breaks the send.
 */

const fetchMock = vi.fn()
const beginReply = vi.fn()
const reconcileReply = vi.fn()
const rejectReply = vi.fn()
vi.stubGlobal('fetch', fetchMock)

vi.mock('@/lib/whatsapp/reply-billing', () => ({
  beginWhatsAppReplySend: (...args: unknown[]) => beginReply(...args),
  reconcileWhatsAppReply: (...args: unknown[]) => reconcileReply(...args),
  rejectWhatsAppReplySend: (...args: unknown[]) => rejectReply(...args),
}))

let db = makeFakeDb()
let serviceClient: () => unknown = () => db.client

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => serviceClient(),
  requireServiceClient: () => serviceClient(),
}))

vi.mock('@/lib/platform-config', () => ({
  getWhatsAppPlatformConfig: vi
    .fn()
    .mockResolvedValue({ accessToken: 'test-token', phoneNumberId: 'phone-123' }),
}))

import { markMessageAsRead, sendTypingIndicator, sendWhatsAppMessage, sendWhatsAppTemplate } from '@/lib/whatsapp/client'

function metaOk(id: string | null) {
  return new Response(JSON.stringify(id ? { messaging_product: 'whatsapp', messages: [{ id }] } : {}), { status: 200 })
}

beforeEach(() => {
  fetchMock.mockReset()
  beginReply.mockReset().mockResolvedValue({ state: 'legacy' })
  reconcileReply.mockReset().mockResolvedValue(undefined)
  rejectReply.mockReset().mockResolvedValue(undefined)
  db = makeFakeDb()
  serviceClient = () => db.client
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('sendWhatsAppMessage cost recording', () => {
  it('makes no Meta request for an unavailable hold or a previously accepted send', async () => {
    const meta = { companyId: 'co-1', purpose: 'bot_reply' } as const
    beginReply.mockResolvedValueOnce({ state: 'blocked', wamid: null })
    await expect(sendWhatsAppMessage('+15551234567', {}, meta)).resolves.toBeNull()
    beginReply.mockResolvedValueOnce({ state: 'blocked', wamid: 'wamid.known' })
    await expect(sendWhatsAppMessage('+15551234567', {}, meta)).resolves.toBe('wamid.known')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the hold correlation to Meta and keeps the provider cost linked to it', async () => {
    const id = '00000000-0000-5000-a000-000000000001'
    beginReply.mockResolvedValueOnce({ state: 'send', id })
    fetchMock.mockResolvedValueOnce(metaOk('wamid.metered'))
    await expect(sendWhatsAppMessage('+15551234567', {}, { companyId: 'co-1', purpose: 'bot_reply' }))
      .resolves.toBe('wamid.metered')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ biz_opaque_callback_data: `xtimator-reply:${id}` })
    expect(reconcileReply).toHaveBeenCalledWith('wamid.metered', id, '+15551234567')
    expect(db.tables.messaging_cost_events[0]).toMatchObject({ whatsapp_reply_hold_id: id })
  })

  it('returns the wamid and records the row with purpose, billable, company and market', async () => {
    fetchMock.mockResolvedValueOnce(metaOk('wamid.HBg1'))
    const wamid = await sendWhatsAppMessage(
      '+5511999990000',
      { type: 'text', text: { body: 'Hello' } },
      { companyId: 'co-1', purpose: 'bot_reply', billable: true }
    )
    expect(wamid).toBe('wamid.HBg1')
    expect(db.tables.messaging_cost_events).toHaveLength(1)
    expect(db.tables.messaging_cost_events[0]).toMatchObject({
      company_id: 'co-1',
      channel: 'whatsapp',
      provider: 'meta',
      provider_message_id: 'wamid.HBg1',
      purpose: 'bot_reply',
      billable: true,
      market: 'BR',
      status: 'sent',
      cost_usd: null, // priced only when Meta's delivered status arrives
    })
  })

  it('records the onboarding welcome as a non-billable platform cost, even if a caller asks to bill it', async () => {
    fetchMock.mockResolvedValueOnce(metaOk('wamid.W'))
    await sendWhatsAppMessage('+15551234567', { type: 'text', text: { body: 'Welcome' } }, { companyId: 'co-1', purpose: 'welcome', billable: true })
    expect(db.tables.messaging_cost_events[0]).toMatchObject({ purpose: 'welcome', billable: false, company_id: 'co-1' })
  })

  it('records the unknown-sender reply without a company, never billable', async () => {
    fetchMock.mockResolvedValueOnce(metaOk('wamid.U'))
    await sendWhatsAppMessage('+15551234567', { type: 'text', text: { body: 'Sign up' } }, { companyId: null, purpose: 'unknown_sender', billable: false })
    expect(db.tables.messaging_cost_events[0]).toMatchObject({ purpose: 'unknown_sender', billable: false, company_id: null })
  })

  it('a caller that passes no meta is recorded as unclassified and non-billable', async () => {
    fetchMock.mockResolvedValueOnce(metaOk('wamid.N'))
    await sendWhatsAppMessage('+15551234567', { type: 'text', text: { body: 'x' } })
    expect(db.tables.messaging_cost_events[0]).toMatchObject({ purpose: 'unclassified', billable: false, company_id: null })
  })

  it('returns null and records nothing when Meta returns no message id', async () => {
    fetchMock.mockResolvedValueOnce(metaOk(null))
    const wamid = await sendWhatsAppMessage('+15551234567', { type: 'text', text: { body: 'x' } }, { companyId: 'co-1', purpose: 'bot_reply' })
    expect(wamid).toBeNull()
    expect(db.tables.messaging_cost_events ?? []).toHaveLength(0)
  })

  it('records nothing and still throws on a non-2xx Meta response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('bad', { status: 400 }))
    await expect(
      sendWhatsAppMessage('+15551234567', { type: 'text', text: { body: 'x' } }, { companyId: 'co-1', purpose: 'bot_reply' })
    ).rejects.toThrow(/sendMessage failed 400/)
    expect(db.tables.messaging_cost_events ?? []).toHaveLength(0)
  })

  it('never throws into the send path when recording fails', async () => {
    fetchMock.mockResolvedValueOnce(metaOk('wamid.OK'))
    serviceClient = () => {
      throw new Error('db down')
    }
    await expect(
      sendWhatsAppMessage('+15551234567', { type: 'text', text: { body: 'x' } }, { companyId: 'co-1', purpose: 'bot_reply' })
    ).resolves.toBe('wamid.OK')
  })

  it('the development kill switch returns null, sends nothing and records nothing', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const wamid = await sendWhatsAppMessage('+15551234567', { type: 'text', text: { body: 'x' } }, { companyId: 'co-1', purpose: 'bot_reply' })
    expect(wamid).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db.tables.messaging_cost_events ?? []).toHaveLength(0)
  })

  it('blocks outbound effects by default in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('WHATSAPP_ROLLOUT', undefined)
    await expect(sendWhatsAppMessage('+15551234567', {})).resolves.toBeNull()
    await markMessageAsRead('wamid.inbound')
    await sendTypingIndicator('wamid.inbound')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('allows only the scoped phone and company in pilot, including read and typing effects', async () => {
    const phone = '+15551234567'
    const companyId = '00000000-0000-0000-0000-000000000001'
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('WHATSAPP_ROLLOUT', 'pilot')
    vi.stubEnv('WHATSAPP_PILOT_RECIPIENTS', `${companyId}:${phone}`)
    await expect(sendWhatsAppMessage(phone, {}, { companyId: 'co-2', purpose: 'bot_reply' })).resolves.toBeNull()
    await markMessageAsRead('wamid.inbound', { phone, companyId: 'co-2' })
    await sendTypingIndicator('wamid.inbound')
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce(metaOk('wamid.pilot'))
    fetchMock.mockResolvedValueOnce(new Response('{}'))
    fetchMock.mockResolvedValueOnce(new Response('{}'))
    await expect(sendWhatsAppMessage(phone, { to: '+15550000000' }, { companyId, purpose: 'bot_reply' })).resolves.toBe('wamid.pilot')
    await markMessageAsRead('wamid.inbound', { phone, companyId })
    await sendTypingIndicator('wamid.inbound', { phone, companyId })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ to: phone })
  })

  it('sendWhatsAppTemplate returns the wamid and carries the attribution (owner notification)', async () => {
    fetchMock.mockResolvedValueOnce(metaOk('wamid.T'))
    const wamid = await sendWhatsAppTemplate(
      '+15551234567',
      { name: 'estimate_viewed', languageCode: 'en_US', bodyVariables: ['Jane'] },
      { companyId: 'co-2', purpose: 'owner_notification', billable: true }
    )
    expect(wamid).toBe('wamid.T')
    expect(db.tables.messaging_cost_events[0]).toMatchObject({
      company_id: 'co-2',
      purpose: 'owner_notification',
      billable: true,
      market: 'US',
    })
  })
})
