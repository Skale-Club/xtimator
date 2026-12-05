/**
 * Phase 67: Inngest function — processes inbound WhatsApp messages via a
 * LangGraph StateGraph that fans out to parallel processMessage branches
 * (one per inbound message), converges at gather, then runs
 * generateEstimate → evaluateVagueness → askDetails | sendConfirmation.
 *
 * Implements:
 *   - INNGEST-07 (WhatsApp handler dispatches via Inngest)
 *   - INNGEST-06 (idempotent via event.data.batchKey)
 */
import { inngest } from '@/lib/inngest/client'
import { assertCompanyWritable } from '@/lib/demo/guard'
import { sendTypingIndicator, sendWhatsAppMessage } from '@/lib/whatsapp/client'
import { logOutboundMessage } from '@/lib/whatsapp/conversations'
import { requireServiceClient } from '@/lib/supabase/service'
import type { WhatsAppMessage } from '@/lib/whatsapp/types'
import {
  EVENT_WHATSAPP_PROCESS,
  EVENT_WHATSAPP_INTENT,
  type WhatsAppProcessPayload,
  type WhatsAppIntentPayload,
} from '@/lib/inngest/events'
import { langfuseProcessor } from '@/instrumentation'
import { debitWhatsAppEstimate, waGenerationAttemptId } from '@/lib/whatsapp/credits'
import { isWhatsAppJobAuthorized } from '@/lib/whatsapp/job-authority'
import { policyReplyText } from '@/lib/whatsapp/message-policy'
import { resolveOwnerLanguage } from '@/lib/whatsapp/owner-language'
import { isWhatsAppRolloutRecipientAllowed } from '@/lib/whatsapp/outbound-guard'
import { admitWhatsAppReply, releaseUnusedWhatsAppReply, withWhatsAppReplyScope } from '@/lib/whatsapp/reply-billing'
import { getEstimatedCredits } from '@/lib/billing/estimated-credits'
import { replyWhatsAppAdmissionDenied } from '@/lib/whatsapp/handler'

// Last-line-of-defense reply. Sent when the estimate graph (or anything around it)
// throws so the owner is NEVER left with read+typing and total silence — the
// recurring whatsapp-inbound-no-reply bug. Best-effort: never throws.
const FALLBACK_ERROR_REPLY =
  "Sorry, I hit a problem generating your estimate. Please try again in a moment — if it keeps happening, describe the job in a text message."

async function sendFallbackReply(ownerPhone: string, companyId?: string): Promise<void> {
  const body = companyId
    ? policyReplyText('try_again', await resolveOwnerLanguage(requireServiceClient(), companyId))
    : FALLBACK_ERROR_REPLY
  const wamid = await sendWhatsAppMessage(
    ownerPhone,
    {
      type: 'text',
      text: { body },
    },
    { companyId: companyId ?? null, purpose: 'bot_reply', billable: false }
  ).catch((sendErr) => {
    console.error('[WhatsApp] fallback error reply failed:', sendErr)
    return null
  })
  if (companyId) {
    logOutboundMessage(requireServiceClient(), {
      companyId,
      contactPhone: ownerPhone,
      body,
      msgType: 'text',
      waMessageId: wamid,
      status: 'sent',
    }).catch(() => undefined)
  }
}

export const whatsAppProcessJob = inngest.createFunction(
  {
    id: 'whatsapp-process',
    idempotency: 'event.data.batchKey',
    concurrency: { limit: 1, key: 'event.data.ownerPhone' },
    retries: 1,
    // After all retries exhaust, guarantee the owner gets a reply instead of
    // silent read+typing. This is the durable fix for whatsapp-inbound-no-reply:
    // whatever killed the run (dead OpenRouter key, transcription failure, etc.),
    // the owner is told to retry rather than left waiting forever.
    onFailure: async ({ event }) => {
      const payload = (event as { data?: { event?: { data?: WhatsAppProcessPayload } } })
        .data?.event?.data
      if (!payload?.ownerPhone) return
      if (!isWhatsAppRolloutRecipientAllowed(payload.ownerPhone, payload.companyId)) return
      const denied = await assertCompanyWritable(payload.companyId)
      if (denied) return
      if (!await isWhatsAppJobAuthorized(payload.companyId, payload.ownerPhone, payload.senderUserId)) return
      await sendFallbackReply(payload.ownerPhone, payload.companyId)
    },
    triggers: [{ event: EVENT_WHATSAPP_PROCESS }],
  },
  async ({ event, step }) => {
    const data = event.data as Omit<WhatsAppProcessPayload, 'messages'> & {
      messages: WhatsAppMessage[]
    }
    const { companyId, projectId, ownerPhone, messages } = data
    if (!isWhatsAppRolloutRecipientAllowed(ownerPhone, companyId)) {
      return { skipped: true, reason: 'rollout_restricted' as const }
    }
    const denied = await assertCompanyWritable(companyId)
    if (denied) return { skipped: true, reason: 'demo_readonly' as const }
    if (!await isWhatsAppJobAuthorized(companyId, ownerPhone, data.senderUserId)) {
      return { skipped: true, reason: 'sender_revoked' as const }
    }
    const admission = await step.run('admit-whatsapp-reply', async () => admitWhatsAppReply({
      companyId, phone: ownerPhone, key: data.batchKey,
    }, await getEstimatedCredits('estimate')))
    if (admission.state !== 'accepted') {
      await step.run('reply-admission-denied', () => replyWhatsAppAdmissionDenied(
        companyId, ownerPhone, requireServiceClient(), admission.state,
      ))
      return { skipped: true, reason: admission.state }
    }
    // HARD-07: capture a single server-trusted graph-entry timestamp OUTSIDE
    // step.run('orchestrate-estimate') so an Inngest retry of that step reuses the
    // same value — the replay-safety guarantee for the finalize TTL (mirrors
    // generate-estimate.ts t0).
    const requestedAt = await step.run('capture-requested-at', async () => Date.now())

    // Refresh typing indicator before AI generation (best-effort UX feedback).
    // This step stays outside the graph so it fires before the graph starts.
    await step.run('refresh-typing', async () => {
      const lastMsgId = messages[messages.length - 1]?.id
      if (lastMsgId) await sendTypingIndicator(lastMsgId, { phone: ownerPhone, companyId }).catch(() => undefined)
    })

    // Ingest and generate before the reply step. The stable batch identity
    // correlates the saved generation, credit debit and outbound reservation.
    const attemptId = waGenerationAttemptId(
      data.batchKey || `${projectId}:${messages.map((m) => m.id).join(',')}`
    )

    const result = await step.run('orchestrate-estimate', async () => {
      const { buildEstimateGraph } = await import('@/lib/whatsapp/estimate-graph')
      const graph = buildEstimateGraph()
      const result = await withWhatsAppReplyScope(admission.scope, () => graph.invoke({
        companyId,
        projectId,
        channel: 'whatsapp',
        ownerPhone,
        messages,
        senderUserId: data.senderUserId,
        currentMessage: undefined,
        mediaResults: [],
        estimateId: undefined,
        estimateLanguage: undefined,
        isVague: undefined,
        requestedAt,
        attemptId,
        normalizedMedia: data.normalizedMedia,
        deferDelivery: true,
      }))

      // OBS-03: flush Langfuse spans before step.run returns (Pitfall 3 — serverless suspension).
      // Telemetry failure cannot replay a committed generation.
      await langfuseProcessor?.forceFlush().catch(() => undefined)

      return result
    })

    // Phase 2a: debit the generation exactly like the web job (generate-estimate.ts
    // 'record-credit-debit'): its own retry-isolated step AFTER the work, never
    // blocking the owner's reply (debitWhatsAppEstimate never throws). A run that
    // ended in failure-as-state (no estimate produced) is not charged, as on the web
    // where a failed job never reaches the debit step. Needs-details (vague) runs
    // spent real money and are debited, like the web. BYOK is skipped centrally.
    const failed = Boolean((result as { failure?: unknown } | null)?.failure)
    if (!failed) {
      await step.run('record-credit-debit', async () => {
        await debitWhatsAppEstimate({ companyId, attemptId })
      })
    }

    await step.run('deliver-estimate-reply', async () => {
      if (!await isWhatsAppJobAuthorized(companyId, ownerPhone, data.senderUserId)) return
      const { buildEstimateGraph } = await import('@/lib/whatsapp/estimate-graph')
      await withWhatsAppReplyScope(admission.scope, () =>
        buildEstimateGraph().deliver(result, { ownerPhone, senderUserId: data.senderUserId, attemptId }))
      await releaseUnusedWhatsAppReply(admission.scope)
    })
    return result
  }
)

/**
 * Quick task 260603-lrf — whatsAppIntentRouterJob.
 *
 * Runs the intent-router graph for session-state inbound (dispatched by
 * handler.ts as EVENT_WHATSAPP_INTENT for awaiting_confirm). Heavy work
 * (normalization: audio download + Whisper, the classifier LLM call) runs OFF
 * the Meta webhook ack path. Idempotent via event.data.batchKey (wa-intent-{id}).
 *
 * whatsAppProcessJob (the CREATE path above) is intentionally untouched.
 */
export const whatsAppIntentRouterJob = inngest.createFunction(
  {
    id: 'whatsapp-intent',
    idempotency: 'event.data.batchKey',
    concurrency: { limit: 1, key: 'event.data.ownerPhone' },
    retries: 1,
    onFailure: async ({ event }) => {
      const payload = (event as { data?: { event?: { data?: WhatsAppIntentPayload } } }).data?.event?.data
      if (!payload?.ownerPhone || await assertCompanyWritable(payload.companyId)) return
      if (!isWhatsAppRolloutRecipientAllowed(payload.ownerPhone, payload.companyId)) return
      if (!await isWhatsAppJobAuthorized(payload.companyId, payload.ownerPhone, payload.senderUserId)) return
      await sendFallbackReply(payload.ownerPhone, payload.companyId)
    },
    triggers: [{ event: EVENT_WHATSAPP_INTENT }],
  },
  async ({ event, step }) => {
    const data = event.data as Omit<WhatsAppIntentPayload, 'message'> & {
      message: WhatsAppMessage
    }
    const { companyId, ownerPhone, fromPhone, message, session } = data
    if (!isWhatsAppRolloutRecipientAllowed(ownerPhone, companyId)) {
      return { skipped: true, reason: 'rollout_restricted' as const }
    }
    const denied = await assertCompanyWritable(companyId)
    if (denied) return { skipped: true, reason: 'demo_readonly' as const }
    if (!await isWhatsAppJobAuthorized(companyId, ownerPhone, data.senderUserId)) {
      return { skipped: true, reason: 'sender_revoked' as const }
    }
    const admission = await step.run('admit-whatsapp-reply', async () => admitWhatsAppReply({
      companyId, phone: ownerPhone, key: data.batchKey,
    }, await getEstimatedCredits('chat')))
    if (admission.state !== 'accepted') {
      await step.run('reply-admission-denied', () => replyWhatsAppAdmissionDenied(
        companyId, ownerPhone, requireServiceClient(), admission.state,
      ))
      return { skipped: true, reason: admission.state }
    }

    // Refresh typing indicator before the (slower) classify work — best-effort.
    await step.run('refresh-typing', async () => {
      if (message?.id) await sendTypingIndicator(message.id, { phone: ownerPhone, companyId }).catch(() => undefined)
    })

    return await step.run('route-intent', () => withWhatsAppReplyScope(admission.scope, async () => {
      const { classifyAndRoute } = await import('@/lib/whatsapp/intent-router')
      const { requireServiceClient } = await import('@/lib/supabase/service')
      await classifyAndRoute({
        companyId,
        ownerPhone,
        fromPhone,
        messages: data.messages as WhatsAppMessage[] | undefined,
        message,
        session,
        senderUserId: data.senderUserId,
        pendingSendId: data.pendingSendId,
        batchKey: data.batchKey,
        supabase: requireServiceClient(),
      })
      return { routed: true }
    }))
  }
)
