// @vitest-environment node
import { expect, it, vi } from 'vitest'

vi.mock('@/lib/sms/verify-webhook', () => ({ verifyTwilioSignature: vi.fn(() => true) }))
vi.mock('@/lib/platform-config', () => ({ getTwilioConfig: vi.fn(async () => ({ authToken: 'synthetic', accountSid: 'synthetic', fromPhone: '+15550000000' })) }))
vi.mock('@/lib/supabase/service', () => ({ requireServiceClient: vi.fn() }))
vi.mock('@/lib/utils/site-url', () => ({ resolveBaseUrl: () => 'https://xtimator.com' }))
vi.mock('@/lib/demo/guard', () => ({ assertCompanyWritable: vi.fn(async () => null) }))

import { POST } from '@/app/api/webhooks/twilio/route'
import { requireServiceClient } from '@/lib/supabase/service'

it('reproduces a failed STOP suppression being acknowledged and its replay skipped', async () => {
  let eventStored = false
  const update = vi.fn(() => ({ eq: async () => ({ data: null, error: { message: 'Synthetic database write failure' } }) }))
  const insert = vi.fn(async () => { eventStored = true; return { data: null, error: null } })
  const service = {
    from: (table: string) => {
      if (table === 'clients') return {
        select: () => ({ eq: async () => ({ data: [{ id: 'client-1', company_id: 'company-1', sms_consent_status: 'granted' }], error: null }) }),
        update,
      }
      if (table === 'client_message_events') return {
        select: () => ({ eq: () => ({ limit: async () => ({ data: eventStored ? [{ id: 'event-1' }] : [], error: null }) }) }),
        insert,
      }
      throw new Error('Unexpected table')
    },
  }
  vi.mocked(requireServiceClient).mockReturnValue(service as never)
  const request = () => new Request('https://xtimator.com/api/webhooks/twilio', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': 'synthetic-verified-at-boundary' },
    body: new URLSearchParams({ Body: 'STOP', From: '+15551234567', MessageSid: 'SM-synthetic' }),
  })

  // A passing probe confirms the defect; signature verification is mocked only
  // to enter the signed business path, and no external service is called.
  expect((await POST(request())).status).toBe(200)
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ sms_consent_status: 'revoked' }))
  expect(eventStored).toBe(true)
  expect((await POST(request())).status).toBe(200)
  expect(update).toHaveBeenCalledTimes(1)
  expect(insert).toHaveBeenCalledTimes(1)
})
