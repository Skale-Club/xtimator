import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/sms/verify-webhook', () => ({ verifyTwilioSignature: vi.fn() }))
vi.mock('@/lib/platform-config', () => ({ getTwilioConfig: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ requireServiceClient: vi.fn() }))
vi.mock('@/lib/utils/site-url', () => ({ resolveBaseUrl: () => 'https://xtimator.com' }))
vi.mock('@/lib/demo/config', () => ({ getDemoCompanyId: () => '0000de00-0000-0000-0000-000000000001' }))

import { POST } from '@/app/api/webhooks/twilio/route'
import { verifyTwilioSignature } from '@/lib/sms/verify-webhook'
import { getTwilioConfig } from '@/lib/platform-config'
import { requireServiceClient } from '@/lib/supabase/service'

const rpc = vi.fn()
const fields = { Body: 'STOP', From: '+15551234567', MessageSid: 'SM-test' }
function request(values = fields) {
  return new Request('http://0.0.0.0:3000/api/webhooks/twilio', {
    method: 'POST', body: new URLSearchParams(values),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': 'synthetic-signature' },
  })
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getTwilioConfig).mockResolvedValue({ accountSid: 'synthetic', authToken: 'synthetic', fromPhone: '+15550000000' })
  vi.mocked(verifyTwilioSignature).mockReturnValue(true)
  vi.mocked(requireServiceClient).mockReturnValue({ rpc } as never)
  rpc.mockResolvedValue({ data: { duplicate: false }, error: null })
})

describe('signed inbound SMS transaction boundary', () => {
  it('rejects a bad signature before opening the business database', async () => {
    vi.mocked(verifyTwilioSignature).mockReturnValue(false)
    expect((await POST(request())).status).toBe(401)
    expect(requireServiceClient).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })
  it('fails closed when Twilio is unconfigured', async () => {
    vi.mocked(getTwilioConfig).mockResolvedValue(null)
    expect((await POST(request())).status).toBe(401)
    expect(verifyTwilioSignature).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })
  it('verifies the decoded original fields against the canonical public URL', async () => {
    const values = { ...fields, Body: ' STOP! ' }
    expect((await POST(request(values))).status).toBe(200)
    expect(verifyTwilioSignature).toHaveBeenCalledWith('https://xtimator.com/api/webhooks/twilio', values, 'synthetic-signature', 'synthetic')
    expect(rpc).toHaveBeenCalledWith('process_twilio_inbound_sms', {
      p_message_sid: fields.MessageSid, p_from_phone: fields.From, p_body: values.Body,
      p_keyword: 'stop', p_demo_company_id: '0000de00-0000-0000-0000-000000000001',
    })
  })
  it.each([['START', 'start'], ['HELP', 'help'], ['Call me back', 'other']])('passes %s to the same durable transaction', async (body, keyword) => {
    expect((await POST(request({ ...fields, Body: body }))).status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('process_twilio_inbound_sms', expect.objectContaining({ p_keyword: keyword }))
  })
  it('does not acknowledge a failed consent transaction, allowing the same signed message to recover', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'Synthetic update failed' } })
    expect((await POST(request())).status).toBe(503)
    expect((await POST(request())).status).toBe(200)
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1])
  })
  it('acknowledges an already committed duplicate without alternate writes', async () => {
    rpc.mockResolvedValue({ data: { duplicate: true }, error: null })
    expect((await POST(request())).status).toBe(200)
    expect(rpc).toHaveBeenCalledTimes(1)
  })
  it('does not acknowledge thrown database or configuration errors', async () => {
    rpc.mockRejectedValueOnce(new Error('Synthetic outage'))
    expect((await POST(request())).status).toBe(503)
    vi.mocked(getTwilioConfig).mockRejectedValueOnce(new Error('Synthetic config outage'))
    expect((await POST(request())).status).toBe(503)
  })
  it.each([{ ...fields, MessageSid: '' }, { ...fields, From: '' }, { ...fields, Body: 'x'.repeat(16_001) }])('rejects malformed signed fields without mutation', async values => {
    expect((await POST(request(values))).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
})
