import { requireServiceClient } from '@/lib/supabase/service'
import { getTwilioConfig } from '@/lib/platform-config'
import { verifyTwilioSignature } from '@/lib/sms/verify-webhook'
import { classifyInboundKeyword } from '@/lib/sms/inbound-keywords'
import { resolveBaseUrl } from '@/lib/utils/site-url'
import { getDemoCompanyId } from '@/lib/demo/config'

/** Signed inbound SMS. Consent changes and the replay marker commit together. */
export async function POST(request: Request) {
  const rawBody = await request.text()
  if (Buffer.byteLength(rawBody) > 64 * 1024) return new Response('Payload too large', { status: 413 })
  const signature = request.headers.get('x-twilio-signature')
  // Twilio signs the public URL, not the standalone server's bind address.
  const url = `${resolveBaseUrl(request)}/api/webhooks/twilio`
  try {
    const twilio = await getTwilioConfig()
    const params = Object.fromEntries(new URLSearchParams(rawBody))
    if (!twilio || !verifyTwilioSignature(url, params, signature, twilio.authToken)) {
      return new Response('Unauthorized', { status: 401 })
    }
    const messageSid = params.MessageSid ?? ''
    const from = params.From ?? ''
    const body = params.Body ?? ''
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(messageSid) || !/^\+[1-9]\d{9,14}$/.test(from) || body.length > 16_000) {
      return new Response('Invalid payload', { status: 400 })
    }
    // The service-only RPC excludes demo companies, locks matching clients,
    // applies STOP/START and writes the event in one transaction. A failed
    // write leaves no replay marker, so a retry can repair the operation.
    const { error } = await requireServiceClient().rpc('process_twilio_inbound_sms', {
      p_message_sid: messageSid,
      p_from_phone: from,
      p_body: body,
      p_keyword: classifyInboundKeyword(body),
      p_demo_company_id: getDemoCompanyId(),
    })
    if (error) throw new Error('SMS consent transaction failed')
    return new Response('OK', { status: 200 })
  } catch {
    // Do not acknowledge failed processing or log phone/message/credential data.
    return new Response('Temporarily unavailable', { status: 503 })
  }
}
