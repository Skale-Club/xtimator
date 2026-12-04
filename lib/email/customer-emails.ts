import 'server-only'
import { getIntegrationKey } from '@/lib/platform-config'
import { customerEmailFrom } from '@/lib/email/sender'
import type { MessagingMeta } from '@/lib/billing/messaging-events'

/**
 * lib/email/customer-emails.ts
 *
 * The Resend-calling primitive for end-customer email (CUST-01) — the email-side
 * sibling to `lib/sms/client.ts`'s `sendCustomerSms()`. Deliberately isolated: no
 * template/audit logic here, just dispatch. The "honest sender identity" rule
 * (`{{business_name}} via Xtimator`) lives in exactly one function,
 * `customerEmailFrom()` (`lib/email/sender.ts`), which this always calls.
 *
 * Contract (never-throw, best-effort, mirrors `sendSms()`):
 *   - Empty `toEmail` -> `{ ok: false, error: 'no_recipient', ...rejected }`, no Resend call.
 *   - No Resend key configured -> `{ ok: false, error: 'resend_unconfigured', ...rejected }`,
 *     no Resend call, `console.warn`.
 *   - Resend responds with an error -> `{ ok: false, error: <message> }`.
 *   - Resend throws/rejects -> caught, `console.warn`, `{ ok: false, error: 'send_failed' }`.
 *   - Success -> `{ ok: true, id: data.id }`.
 */

export interface CustomerEmailAttachment {
  filename: string
  content: Buffer
}

export interface SendCustomerEmailParams {
  classifyRejection?: boolean
  toEmail: string
  toName?: string | null
  businessName: string
  subject: string
  html: string
  text: string
  attachments?: CustomerEmailAttachment[]
  idempotencyKey?: string
  /**
   * Phase 2b: attribution for the per-message cost row (who pays, why, billable).
   * Omitted = recorded as an 'unclassified', non-billable platform send.
   */
  meta?: MessagingMeta
}

export interface SendCustomerEmailResult {
  ok: boolean
  id?: string
  confirmedNotSent?: true
  error?: string
}

/**
 * @internal — call `sendCustomerMessage()` (177-06's orchestrator), never directly.
 * This primitive performs no consent/suppression/quiet-hours gating and no
 * compliance-audit logging; `sendCustomerMessage()` is the only caller that
 * requires a real `SendPermit` and unconditionally logs the attempt.
 */
export async function sendCustomerEmail(
  params: SendCustomerEmailParams
): Promise<SendCustomerEmailResult> {
  const rejected = params.classifyRejection ? { confirmedNotSent: true as const } : {}
  if (!params.toEmail) {
    return { ok: false, error: 'no_recipient', ...rejected }
  }

  let key
  try {
    key = await getIntegrationKey('resend')
  } catch (error) {
    if (!params.classifyRejection) throw error
    return { ok: false, error: 'resend_lookup_failed', ...rejected }
  }
  if (!key) {
    console.warn('[customer-emails] no resend key — refusing to send')
    return { ok: false, error: 'resend_unconfigured', ...rejected }
  }

  try {
    const { Resend } = await import('resend')
    const resend = new Resend(key)
    const payload = {
      from: customerEmailFrom(params.businessName),
      to: params.toEmail,
      subject: params.subject,
      html: params.html,
      text: params.text,
      ...(params.attachments?.length ? { attachments: params.attachments } : {}),
    }
    const { data, error } = params.idempotencyKey
      ? await resend.emails.send(payload, { idempotencyKey: params.idempotencyKey })
      : await resend.emails.send(payload)

    if (error) {
      return { ok: false, error: params.idempotencyKey ? error.name : error.message,
        ...([400, 401, 403, 404, 422, 429].includes(error.statusCode ?? 0) ? rejected : {}),
      }
    }
    if (params.idempotencyKey && !data?.id?.trim()) {
      return { ok: false, error: 'provider_acceptance_unverified' }
    }
    // Phase 2b: record the per-message cost (best-effort, never throws).
    try {
      const { recordEmailSent } = await import('@/lib/billing/messaging-cost')
      await recordEmailSent({
        id: data?.id ?? null,
        meta: params.meta ?? { companyId: null, purpose: 'unclassified', billable: false },
      })
    } catch (e) {
      console.warn('[customer-emails] cost record failed:', e instanceof Error ? e.message : String(e))
    }
    return { ok: true, id: data?.id }
  } catch (e) {
    console.warn(
      '[customer-emails] send failed:',
      params.idempotencyKey ? 'receipt delivery attempt failed' : e instanceof Error ? e.message : String(e)
    )
    return { ok: false, error: 'send_failed' }
  }
}
