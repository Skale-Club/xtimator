import 'server-only'
import { getTwilioConfig, getTwilioCustomerMessagingConfig } from '@/lib/platform-config'
import type { MessagingMeta } from '@/lib/billing/messaging-events'

/**
 * Phase 104 (NOTIF-04) — Twilio SMS send primitive.
 *
 * Extracted from the proven REST path in `app/api/estimates/[id]/send-sms/route.ts`
 * (URL + Basic auth + a From/To/Body urlencoded body). NO Twilio SDK — the
 * REST-over-`fetch` shape is the established repo convention.
 *
 * Contract (never-throw, best-effort):
 *   - Reads creds via `getTwilioConfig()`. If `null` (unconfigured) → returns
 *     `{ ok: false, error: 'twilio_unconfigured' }` WITHOUT calling fetch.
 *   - On a 2xx Twilio response → `{ ok: true, sid }`.
 *   - On a non-2xx response or a thrown fetch → `{ ok: false, error }`. Never throws.
 *
 * Secrets stay in `platform_integrations` (encrypted, admin-managed) — read only
 * via `getTwilioConfig()`. NO secret literals here.
 */

export interface SendSmsResult {
  ok: boolean
  sid?: string
  error?: string
  confirmedNotSent?: true
  deliveryFailure?: 'permanent' | 'retryable' | 'ambiguous'
}

/**
 * Phase 2b: after Twilio ACCEPTS a send, record one `messaging_cost_events` row
 * (segments from Twilio's `num_segments`, else estimated from the body; cost =
 * segments x the destination country's per-segment rate). A failed API call
 * records nothing. Never throws. Dynamic import keeps the billing modules off the
 * module graph of every importer of this file.
 */
async function recordSmsCost(
  to: string,
  body: string,
  data: { sid?: string; num_segments?: string | number },
  meta: MessagingMeta
): Promise<void> {
  try {
    const { recordSmsSent } = await import('@/lib/billing/messaging-cost')
    const numSegments = data.num_segments != null ? Number(data.num_segments) : null
    await recordSmsSent({
      to,
      body,
      sid: data.sid ?? null,
      numSegments: numSegments != null && Number.isFinite(numSegments) ? numSegments : null,
      meta,
    })
  } catch (e) {
    console.warn('[sms.client] cost record failed:', e instanceof Error ? e.message : String(e))
  }
}

/**
 * Owner/platform SMS (shared From number). `meta` attributes the cost; omitted =
 * recorded as an 'unclassified', non-billable platform send.
 */
export async function sendSms(to: string, body: string, meta?: MessagingMeta): Promise<SendSmsResult> {
  let twilio: Awaited<ReturnType<typeof getTwilioConfig>>
  try {
    twilio = await getTwilioConfig()
  } catch {
    // The request has not been sent, so a config lookup failure can be retried.
    return { ok: false, error: 'twilio_config_lookup_failed', deliveryFailure: 'retryable' }
  }
  if (!twilio) {
    return { ok: false, error: 'twilio_unconfigured', deliveryFailure: 'permanent' }
  }

  try {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}/Messages.json`
    const credentials = Buffer.from(
      `${twilio.accountSid}:${twilio.authToken}`,
    ).toString('base64')

    const formData = new URLSearchParams()
    formData.set('From', twilio.fromPhone)
    formData.set('To', to)
    formData.set('Body', body)

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formData.toString(),
    })

    const data = (await res.json().catch(() => ({}))) as {
      sid?: string
      message?: string
      num_segments?: string | number
    }

    if (!res.ok) {
      if (res.status === 429) {
        // Twilio documents that REST requests rejected with 429 are unprocessed.
        return { ok: false, error: data.message ?? 'twilio_429', deliveryFailure: 'retryable' }
      }
      const deliveryFailure = res.status === 408 || res.status >= 500 ? 'ambiguous' : 'permanent'
      return { ok: false, error: data.message ?? `twilio_${res.status}`, deliveryFailure }
    }
    await recordSmsCost(to, body, data, meta ?? { companyId: null, purpose: 'unclassified', billable: false })
    return { ok: true, sid: data.sid }
  } catch (e) {
    console.warn(
      '[sms.client] send failed:',
      e instanceof Error ? e.message : String(e),
    )
    return { ok: false, error: 'send_failed', deliveryFailure: 'ambiguous' }
  }
}

/**
 * @internal — call sendCustomerMessage(), never directly (Phase 178
 * single-funnel guarantee).
 *
 * Phase 177 (CUST-02) — end-customer SMS send primitive, structurally
 * separate from `sendSms()` above. Dispatches via a DEDICATED Twilio
 * Messaging Service (`MessagingServiceSid`) instead of the shared
 * owner-notification `From` number — mixing traffic classes risks carrier
 * reputation blast-radius across every app on the shared number.
 *
 * Contract (never-throw, best-effort, mirrors `sendSms()` exactly):
 *   - Reads creds via `getTwilioCustomerMessagingConfig()`. If `null`
 *     (unconfigured) → returns `{ ok: false, error:
 *     'messaging_service_unconfigured' }` WITHOUT calling fetch. This is the
 *     safety property: unconfigured means DISABLED, never a silent fallback
 *     to the shared number.
 *   - On a 2xx Twilio response → `{ ok: true, sid }`.
 *   - On a non-2xx response or a thrown fetch → `{ ok: false, error }`. Never throws.
 *
 * Secrets stay in `platform_integrations` (encrypted, admin-managed) — read only
 * via `getTwilioCustomerMessagingConfig()`. NO secret literals here.
 */
export async function sendCustomerSms(
  to: string,
  body: string,
  meta?: MessagingMeta,
  classifyRejection = false,
): Promise<SendSmsResult> {
  const rejected = classifyRejection ? { confirmedNotSent: true as const } : {}
  let twilio
  try {
    twilio = await getTwilioCustomerMessagingConfig()
  } catch (error) {
    if (!classifyRejection) throw error
    return { ok: false, error: 'messaging_service_lookup_failed', ...rejected }
  }
  if (!twilio) {
    return { ok: false, error: 'messaging_service_unconfigured', ...rejected }
  }

  try {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}/Messages.json`
    const credentials = Buffer.from(
      `${twilio.accountSid}:${twilio.authToken}`,
    ).toString('base64')

    const formData = new URLSearchParams()
    formData.set('MessagingServiceSid', twilio.messagingServiceSid)
    formData.set('To', to)
    formData.set('Body', body)

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formData.toString(),
    })

    const data = (await res.json().catch(() => ({}))) as {
      sid?: string
      message?: string
      num_segments?: string | number
    }

    if (!res.ok) {
      return { ok: false, error: data.message ?? `twilio_${res.status}`,
        ...([400, 401, 403, 404, 422, 429].includes(res.status) ? rejected : {}),
      }
    }
    await recordSmsCost(to, body, data, meta ?? { companyId: null, purpose: 'unclassified', billable: false })
    return { ok: true, sid: data.sid }
  } catch (e) {
    console.warn(
      '[sms.client] customer send failed:',
      e instanceof Error ? e.message : String(e),
    )
    return { ok: false, error: 'send_failed' }
  }
}
