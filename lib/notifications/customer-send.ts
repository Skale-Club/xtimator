import 'server-only'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { requireServiceClient } from '@/lib/supabase/service'
import type { SendChannel, SendPermit } from '@/lib/notifications/customer-send-gate'
import { sendCustomerEmail } from '@/lib/email/customer-emails'
import type { CustomerEmailAttachment } from '@/lib/email/customer-emails'
import { sendCustomerSms } from '@/lib/sms/client'
import { resolveCustomerCopy } from '@/lib/notifications/customer-template-resolver'
import { logCustomerMessage } from '@/lib/notifications/customer-message-log'
import type { CustomerEventType, CustomerCopyContext } from '@/lib/notifications/customer-copy'
import { assertCompanyWritable } from '@/lib/demo/guard'

/**
 * Phase 177 Plan 06 (CUST-01/02/05) — the ONE neutral orchestrator every
 * end-customer send funnels through: 177-07's legacy send-sms route
 * migration (this milestone) and Phase 178's agentic WhatsApp/MCP paths
 * (next milestone) both call this and only this function.
 *
 * `params.permit` is typed as `SendPermit` (customer-send-gate.ts's
 * unconstructable-outside-that-module branded type) — a caller cannot
 * reach dispatch without first calling assertSendAllowed() and obtaining
 * a real permit. This module imports SendChannel/SendPermit as TYPES ONLY;
 * it has no business calling assertSendAllowed() itself.
 *
 * LOAD-BEARING flow order (mirrors the plan's interfaces block exactly):
 *   1. permit.clientId !== params.clientId -> permit_client_mismatch.
 *      Caller bug, not a customer send attempt — no DB fetch, no dispatch,
 *      no audit log.
 *   2. Neither template nor freeform supplied -> no_content. Same
 *      no-log discipline as step 1.
 *   3. Fetch the client's email/phone/name, tenant-scoped by
 *      (id = clientId AND company_id = companyId) — service client,
 *      mirrors the tenant-scope defense-in-depth already established in
 *      customer-send-gate.ts (service role bypasses RLS, so the
 *      company_id filter must live in the query itself).
 *   4. Missing the channel-appropriate recipient field (email for
 *      'email', phone for 'sms') -> no_recipient_email / no_recipient_phone.
 *      Neither of these logs — no dispatch was attempted.
 *   5. Resolve subject/body: template mode calls resolveCustomerCopy();
 *      freeform mode uses the caller-supplied subject/body as-is, WITH
 *      ONE adopted deviation from the plan's literal text (Wave-2
 *      decision, applied here): an SMS freeform body gets the business
 *      name PREPENDED (`${businessName}: ${body}`) so CUST-02's "the
 *      tenant's business name leads the body" holds on BOTH the
 *      templated path (buildCustomerCopy's 'estimate.sent' SMS copy
 *      already opens with the business name) and the freeform path —
 *      a tenant typing a custom SMS today has no other channel-native way
 *      to identify themselves to the recipient. Freeform EMAIL is left
 *      untouched: the friendly-from (`{{business}} via Xtimator`,
 *      177-04) already carries that identity in the one place email
 *      recipients actually see it (the From line), so prepending the
 *      body there would just duplicate it.
 *   6. Dispatch: 'email' -> sendCustomerEmail() (html = resolved body,
 *      text = stripHtmlTags(body) so Resend always gets a sane
 *      plain-text alternative even when body is 177-05's HTML fallback
 *      copy). 'sms' -> sendCustomerSms(client.phone, body).
 *   7. logCustomerMessage() runs for EVERY step-6 dispatch attempt,
 *      success or failure. Steps 1/2/4 never reach this line.
 *   8. Return { ok, channel, providerMessageId, error }.
 *
 * Never throws — the whole function is wrapped in try/catch; an
 * unexpected exception anywhere in the flow resolves
 * { ok: false, channel: permit.channel, error: 'unexpected_error' }.
 */

export type TriggerSource = 'manual' | 'agentic-whatsapp' | 'agentic-mcp'

interface SendCustomerMessageContent {
  permit: SendPermit
  companyId: string
  /** MUST equal permit.clientId — checked, not assumed (defense-in-depth
   * against a caller passing a permit granted for a different client). */
  clientId: string
  businessName: string
  /** The address authorized by a WhatsApp estimate review. */
  reviewedDestination?: string
  /** Exactly one of template | freeform must be provided. */
  template?: { eventType: CustomerEventType; vars: CustomerCopyContext }
  freeform?: { subject?: string; body: string; text?: string; attachments?: CustomerEmailAttachment[] }
}

export type SendCustomerMessageParams = SendCustomerMessageContent & (
  | { triggerSource: TriggerSource }
  | { triggerSource: 'signature-receipt'; emailDelivery: { recipientSha256: string; idempotencyKey: string } }
)

const receiptEmailSchema = z.email().max(254)

export interface SendCustomerMessageResult {
  ok: boolean
  channel: SendChannel
  providerMessageId?: string
  confirmedNotSent?: true
  beforeDispatch?: boolean
  error?: string
}

interface ClientContactRow {
  email: string | null
  phone: string | null
  name: string | null
}

interface DispatchResult {
  confirmedNotSent?: true
  ok: boolean
  id?: string
  sid?: string
  error?: string
}

/** Module-private. `html.replace(...)` — strips tags, collapses whitespace,
 * trims — so Resend always gets a non-empty plain-text alternative even
 * when `body` is 177-05's HTML fallback copy. */
function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

export async function sendCustomerMessage(
  params: SendCustomerMessageParams,
): Promise<SendCustomerMessageResult> {
  const channel = params.permit.channel
  const receipt = params.triggerSource === 'signature-receipt' ? params.emailDelivery : null
  let dispatched = false
  const refusal = (error: string): SendCustomerMessageResult => ({
    ok: false, channel, error, ...(params.reviewedDestination !== undefined ? { beforeDispatch: true } : {}),
  })

  try {
    // 1. Defense-in-depth: the permit must have been granted for THIS call's
    // declared client, not merely some client.
    if (params.permit.clientId !== params.clientId) {
      return refusal('permit_client_mismatch')
    }

    // 2. Exactly one content source is required.
    if (!params.template && !params.freeform) {
      return refusal('no_content')
    }

    const denied = await assertCompanyWritable(params.companyId)
    if (denied) {
      return refusal(denied.error)
    }

    // 3. Tenant-scoped client contact fetch.
    const svc = requireServiceClient()
    const { data: client, error: clientError } = await svc
      .from('clients')
      .select('email, phone, name')
      .eq('id', params.clientId)
      .eq('company_id', params.companyId)
      .maybeSingle()

    if (clientError) {
      if (receipt) return refusal('contact_read_failed')
      console.warn('[customer-send] clients read failed:', clientError.message)
    }
    const clientRow = client as unknown as ClientContactRow | null

    if (params.reviewedDestination !== undefined) {
      if (clientError) return refusal('contact_read_failed')
      const destination = channel === 'email' ? clientRow?.email?.trim() : clientRow?.phone?.trim()
      if (destination !== params.reviewedDestination) return refusal('reviewed_destination_changed')
    }

    // 4. Channel-appropriate recipient must be on file.
    if (channel === 'email' && !clientRow?.email) {
      return refusal('no_recipient_email')
    }
    if (channel === 'sms' && !clientRow?.phone) {
      return refusal('no_recipient_phone')
    }

    const receiptEmail = receipt ? clientRow?.email?.trim().toLowerCase() : undefined
    if (
      receipt &&
      (channel !== 'email' ||
        !receiptEmail ||
        !receiptEmailSchema.safeParse(receiptEmail).success ||
        createHash('sha256').update(receiptEmail).digest('hex') !== receipt.recipientSha256)
    ) {
      return refusal('receipt_recipient_changed')
    }

    // 5. Resolve subject/body.
    let subject: string | undefined
    let body: string

    if (params.template) {
      const resolved = await resolveCustomerCopy(params.template.eventType, channel, {
        ...params.template.vars,
        businessName: params.template.vars.businessName ?? params.businessName,
        clientName: params.template.vars.clientName ?? clientRow?.name ?? undefined,
      })
      subject = resolved.subject
      body = resolved.body
    } else {
      subject = params.freeform!.subject
      body =
        channel === 'sms'
          ? `${params.businessName}: ${params.freeform!.body}`
          : params.freeform!.body
    }

    // 6. Dispatch.
    let dispatchResult: DispatchResult
    dispatched = true
    if (channel === 'email') {
      dispatchResult = await sendCustomerEmail({
        ...(params.reviewedDestination !== undefined ? { classifyRejection: true } : {}),
        toEmail: receiptEmail ?? clientRow!.email!,
        toName: clientRow?.name ?? null,
        businessName: params.businessName,
        subject: subject ?? `A message from ${params.businessName}`,
        html: body,
        text: (!params.template && params.freeform?.text) || stripHtmlTags(body),
        ...(params.freeform?.attachments?.length ? { attachments: params.freeform.attachments } : {}),
        ...(receipt ? { idempotencyKey: receipt.idempotencyKey } : {}),
        meta: { companyId: params.companyId, purpose: 'customer_message', billable: !receipt },
      })
    } else {
      dispatchResult = await sendCustomerSms(clientRow!.phone!, body, {
        companyId: params.companyId,
        purpose: 'customer_message',
        billable: true,
      }, ...(params.reviewedDestination !== undefined ? [true] as const : []))
    }

    if (dispatchResult.ok && (
      (receipt && !dispatchResult.id?.trim()) ||
      (params.reviewedDestination !== undefined && !dispatchResult.id && !dispatchResult.sid)
    )) {
      dispatchResult = { ok: false, error: 'provider_acceptance_unverified' }
    }

    // 7. Unconditional audit log — every real dispatch attempt, success or
    // failure.
    await logCustomerMessage({
      companyId: params.companyId,
      clientId: params.clientId,
      channel,
      recipientEmail: channel === 'email' ? (receiptEmail ?? clientRow?.email ?? null) : null,
      recipientPhone: channel === 'sms' ? (clientRow?.phone ?? null) : null,
      provider: channel === 'email' ? 'resend' : 'twilio',
      providerMessageId: dispatchResult.id ?? dispatchResult.sid ?? null,
      isTemplate: Boolean(params.template),
      templateEventType: params.template?.eventType ?? null,
      triggerSource: params.triggerSource,
      subject: subject ?? null,
      body: receipt ? '[Signed document link]' : body,
      status: dispatchResult.ok ? 'sent' : 'failed',
      errorMessage: dispatchResult.ok ? null : (dispatchResult.error ?? null),
    })

    // 8. Result.
    return {
      ok: dispatchResult.ok,
      ...(dispatchResult.confirmedNotSent ? { confirmedNotSent: true } : {}),
      channel,
      providerMessageId: dispatchResult.id ?? dispatchResult.sid,
      error: dispatchResult.error,
    }
  } catch (e) {
    console.warn(
      '[customer-send] unexpected:',
      receipt ? 'signature receipt attempt failed' : e instanceof Error ? e.message : String(e),
    )
    return dispatched ? { ok: false, channel, error: 'unexpected_error' } : refusal('unexpected_error')
  }
}
