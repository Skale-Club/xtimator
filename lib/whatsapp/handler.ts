/**
 * Phase 42: WhatsApp Inbound Processing
 * Phase 48: Multi-message debounce (SEED-010) — aggregates messages within a
 *           5-second window into a single estimate.
 * Phase 67: Inngest dispatch (INNGEST-07) — processInboundMessages no longer
 *           runs Whisper / Vision / generate-estimate inline. Pre-flight stays
 *           (entitlements, draft project), then the batch is dispatched to
 *           the whatsAppProcessJob Inngest function so the Meta webhook ack
 *           returns in <1s regardless of inbound media size.
 *
 * Quick task 260603-lrf: the awaiting_confirm branch no longer rejects
 *           non-text media with a canned "reply send or cancel". It now
 *           dispatches EVENT_WHATSAPP_INTENT (single message + session snapshot)
 *           so the intent-router graph — running in Inngest, off the webhook ack
 *           path — normalizes the message (audio→transcript, photo→analysis,
 *           text→as-is) and classifies it into CONFIRM_OR_CANCEL / EDIT / CREATE
 *           / QUERY. This mirrors how the no-session path dispatches
 *           EVENT_WHATSAPP_PROCESS. The awaiting_details debounce path is left
 *           exactly as-is (multi-message continuation must be preserved); only
 *           awaiting_confirm is rerouted through the classifier.
 *
 * Processes inbound WhatsApp messages from business owners.
 * After dispatch, the worker handles audio/text/image ingestion + estimate
 * generation + confirmation reply.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import {
  sendWhatsAppMessage, // still used by processInboundMessages (entitlement rejection)
  markMessageAsRead,
  sendTypingIndicator,
} from '@/lib/whatsapp/client'
import { getWhatsAppPlan } from '@/lib/billing/plan-features'
import { hasWhatsAppReplyAdmission } from '@/lib/whatsapp/reply-billing'
import { checkCredits } from '@/lib/billing/credit-ledger'
import { getEstimatedCredits } from '@/lib/billing/estimated-credits'
import { creditBlockState, billingCreateDenied } from '@/lib/billing/access-guard'
import { creditBlockMessage } from '@/lib/billing/billing-links'
import { logOutboundMessage } from '@/lib/whatsapp/conversations'
import { PLACEHOLDER_PREFIX } from '@/lib/constants/project'
import type { WhatsAppMessage } from '@/lib/whatsapp/types'
import {
  pushToBuffer,
  tryClaimBuffer,
  debounceWait,
} from '@/lib/whatsapp/buffer'
import { resolvePendingByChannelRef } from '@/lib/notifications/agentic-send-confirm'
import {
  classifyInboundMessage,
  policyReplyText,
  type PolicyReplyKey,
} from '@/lib/whatsapp/message-policy'
import { resolveOwnerLanguage } from '@/lib/whatsapp/owner-language'
import { isWhatsAppRolloutRecipientAllowed } from '@/lib/whatsapp/outbound-guard'

type DurableSession = {
  id: string
  state: string
  draft_project_id: string | null
  draft_estimate_id: string | null
  review_generation?: string | null
  reviewed_at?: string | null
}
export type DurableInboundRoute =
  | { kind: 'intent'; session: DurableSession | null; pendingSendId: string | null }
  | { kind: 'details'; session: DurableSession }
  | { kind: 'create' }
export interface DurableBatchContext {
  batchKey?: string
  senderUserId?: string | null
  route?: DurableInboundRoute
  normalizedMedia?: { messageId: string; kind: 'photo' | 'audio'; text: string }
}

/** Freeze this decision in the ingress batch before any downstream dispatch. */
export async function planDurableInboundRoute(
  messages: WhatsAppMessage[], companyId: string, ownerPhone: string, supabase: SupabaseClient,
): Promise<DurableInboundRoute> {
  const now = Date.now()
  let cutoff = now
  let hasProviderTime = false
  for (const { timestamp } of messages) {
    if (typeof timestamp !== 'string' || !/^\d+$/.test(timestamp)) continue
    const seconds = Number(timestamp)
    if (seconds > 0 && Number.isSafeInteger(seconds) && seconds * 1000 <= now) {
      cutoff = Math.min(cutoff, seconds * 1000)
      hasProviderTime = true
    }
  }
  // An inbound reply can only bind to drafts that existed when it was sent.
  // Use the earliest signed timestamp for every message in this frozen route.
  const createdBefore = new Date(cutoff).toISOString()
  const pending = await resolvePendingByChannelRef(supabase, companyId, ownerPhone, {
    throwOnError: true, createdBefore,
  })
  const { data: session, error } = await supabase.from('whatsapp_sessions')
    .select('id, state, draft_project_id, draft_estimate_id, review_generation, reviewed_at')
    .eq('company_id', companyId).eq('phone_number', ownerPhone)
    .lte('created_at', createdBefore).gt('expires_at', new Date(now).toISOString())
    .order('created_at', { ascending: false })
    .limit(1).maybeSingle()
  if (error) throw new Error('WhatsApp current session lookup failed')
  if (pending) return { kind: 'intent', session: null, pendingSendId: pending.id }
  if (session?.state === 'awaiting_confirm') {
    if (!session.draft_project_id || !session.draft_estimate_id) {
      return { kind: 'intent', session: null, pendingSendId: null }
    }
    // Regeneration can advance a session's estimate without recreating the session.
    const { data: estimate, error: estimateError } = await supabase.from('estimates')
      .select('id').eq('company_id', companyId).eq('project_id', session.draft_project_id)
      .eq('id', session.draft_estimate_id).lte('created_at', createdBefore)
      .maybeSingle()
    if (estimateError) throw new Error('WhatsApp confirmation estimate lookup failed', { cause: estimateError })
    if (!estimate) return { kind: 'intent', session: null, pendingSendId: null }
    const { reviewed_at, ...snapshot } = session as DurableSession
    const presentedAt = reviewed_at ? Date.parse(reviewed_at) : Number.NaN
    if (!hasProviderTime || !Number.isFinite(presentedAt) || presentedAt > cutoff) snapshot.review_generation = null
    return { kind: 'intent', session: snapshot, pendingSendId: null }
  }
  if (session?.state === 'awaiting_details') return { kind: 'details', session }
  const hasJobMedia = messages.some((message) => {
    const { action } = classifyInboundMessage(message)
    return action === 'process_audio' || action === 'process_image'
  })
  const hasText = messages.some((message) => message.type === 'text' && message.text?.body.trim())
  return messages.length > 1 && hasJobMedia && !hasText
    ? { kind: 'create' }
    : { kind: 'intent', session: null, pendingSendId: null }
}

/** Queue workers already collected a durable batch: never use an ephemeral buffer. */
export async function processDurableInboundBatch(
  messages: WhatsAppMessage[], companyId: string, fromPhone: string,
  supabase: SupabaseClient, context: DurableBatchContext = {},
): Promise<void> {
  if (!messages.length) return
  const ownerPhone = `+${fromPhone}`
  if (!isWhatsAppRolloutRecipientAllowed(ownerPhone, companyId)) return
  if (await replyIfAccountBlocked(companyId, ownerPhone, supabase)) return
  const recipient = { phone: ownerPhone, companyId }
  for (const message of messages) await markMessageAsRead(message.id, recipient).catch(() => undefined)
  await sendTypingIndicator(messages[messages.length - 1].id, recipient).catch(() => undefined)
  const route = context.route ?? await planDurableInboundRoute(messages, companyId, ownerPhone, supabase)
  if (route.kind !== 'details' && (route.kind === 'create' || (!route.session && !route.pendingSendId))) {
    const authoredTexts = messages.flatMap((message) =>
      message.type === 'text' && message.text?.body.trim() ? [message.text.body] : []
    )
    if (messages.length > 1 && authoredTexts.length) {
      const last = messages[messages.length - 1]
      await dispatchIntentRouter({
        id: last.id, from: last.from, timestamp: last.timestamp,
        type: 'text', text: { body: authoredTexts.join('\n') },
      }, null, companyId, ownerPhone, fromPhone, context.senderUserId, null, messages)
      return
    }
  }
  if (route.kind === 'intent') {
    for (const message of messages) await dispatchIntentRouter(message, route.session,
      companyId, ownerPhone, fromPhone, context.senderUserId, route.pendingSendId)
  } else if (route.kind === 'details') {
    await dispatchToExistingProject(messages, route.session, companyId, ownerPhone, supabase, context)
  } else {
    await processInboundMessages(messages, companyId, fromPhone, supabase, context)
  }
}

function batchProjectId(companyId: string, batchKey: string): string {
  const hex = createHash('sha256').update(`whatsapp-project:${companyId}:${batchKey}`).digest('hex')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`
}

// -------------------------------------------------------------------------
// Per-type policy screen for the batch and awaiting-details paths — the twin of the
// check at the top of the single-message router (lib/whatsapp/message-policy.ts is
// the one decision for all three). Stickers/reactions are dropped silently; video,
// documents and unknown types are dropped and answered ONCE (one short localized
// reply per distinct reason, however many such messages the batch holds). Everything
// else (text, audio, image, location, contacts, interactive replies) is kept.
// Never throws: a failed reply must not lose the rest of the batch.
// -------------------------------------------------------------------------
async function screenBatchByPolicy(
  messages: WhatsAppMessage[],
  supabase: SupabaseClient,
  companyId: string,
  ownerPhone: string
): Promise<WhatsAppMessage[]> {
  const kept: WhatsAppMessage[] = []
  const replies: PolicyReplyKey[] = []
  for (const m of messages) {
    const d = classifyInboundMessage(m)
    if (d.action === 'ignore') continue
    if (d.action === 'reply_unsupported') {
      if (d.reply && !replies.includes(d.reply)) replies.push(d.reply)
      continue
    }
    kept.push(m)
  }
  if (replies.length > 0) {
    try {
      const language = await resolveOwnerLanguage(supabase, companyId)
      for (const key of replies) {
        const body = policyReplyText(key, language)
        const wamid = await sendWhatsAppMessage(
          ownerPhone,
          { type: 'text', text: { body } },
          { companyId, purpose: 'bot_reply', billable: false }
        )
        logOutboundMessage(supabase, {
          companyId,
          contactPhone: ownerPhone,
          body,
          msgType: 'text',
          waMessageId: wamid,
          status: 'sent',
        }).catch(() => undefined)
      }
    } catch (err) {
      console.error('[WhatsApp] policy reply failed', err)
    }
  }
  return kept
}

// -------------------------------------------------------------------------
// Credit recalibration 2026-11-19: a blocked account (paywalled / out of
// credits) gets ONE short reply and nothing else. Before, only the batch
// estimate path was gated: the intent router (EDIT / QUERY / MANAGE agents), an
// awaiting_confirm or awaiting_details session and a pending agentic send ran
// paid AI for an account that could no longer spend. The reply itself is
// platform cost (not billable), so a blocked account never sinks into debt.
// Returns true when the message was answered and must not be processed.
// -------------------------------------------------------------------------
// Owner decision: when the balance cannot be read, paid AI does not run (fail
// closed). The owner gets a plain "try again" in their language, never the
// out-of-credits message (nothing is wrong with the account) and nothing is
// dispatched. The reply is platform cost (not billable).
async function replyCreditCheckUnavailable(
  companyId: string,
  ownerPhone: string,
  supabase: SupabaseClient
): Promise<void> {
  const language = await resolveOwnerLanguage(supabase, companyId)
  const body = policyReplyText('try_again', language)
  const wamid = await sendWhatsAppMessage(
    ownerPhone,
    { type: 'text', text: { body } },
    { companyId, purpose: 'bot_reply', billable: false }
  )
  logOutboundMessage(supabase, {
    companyId,
    contactPhone: ownerPhone,
    body,
    msgType: 'text',
    waMessageId: wamid,
    status: 'sent',
  }).catch(() => undefined)
}

async function replyIfAccountBlocked(
  companyId: string,
  ownerPhone: string,
  supabase: SupabaseClient
): Promise<boolean> {
  if (hasWhatsAppReplyAdmission(companyId, ownerPhone)) return false
  const denied = await billingCreateDenied(companyId, 'chat')
  if (!denied) {
    if ((await getWhatsAppPlan(companyId)).allowed) return false
    await replyWhatsAppAdmissionDenied(companyId, ownerPhone, supabase, 'plan')
    return true
  }
  if (denied.code === 'unavailable') {
    await replyCreditCheckUnavailable(companyId, ownerPhone, supabase)
    return true
  }
  // Credits plan 2026-11-20: a full https link WhatsApp can tap.
  const body = creditBlockMessage(denied.code)
  const wamid = await sendWhatsAppMessage(
    ownerPhone,
    { type: 'text', text: { body } },
    { companyId, purpose: 'bot_reply', billable: false }
  )
  logOutboundMessage(supabase, {
    companyId,
    contactPhone: ownerPhone,
    body,
    msgType: 'text',
    waMessageId: wamid,
    status: 'sent',
  }).catch(() => undefined)
  return true
}

export async function replyWhatsAppAdmissionDenied(
  companyId: string, ownerPhone: string, supabase: SupabaseClient, reason: 'plan' | 'credits' | 'expired',
) {
  if (reason === 'expired') return
  const body = policyReplyText(reason === 'plan' ? 'plan_required' : 'message_credits_required',
    await resolveOwnerLanguage(supabase, companyId))
  const wamid = await sendWhatsAppMessage(ownerPhone, { type: 'text', text: { body } },
    { companyId, purpose: 'ops', billable: false })
  if (wamid) await logOutboundMessage(supabase, {
    companyId, contactPhone: ownerPhone, body, msgType: 'text', waMessageId: wamid, status: 'sent',
  })
}

// -------------------------------------------------------------------------
// Entry point — webhook route calls this fire-and-forget.
//
// Phase 48: routes to debounce buffer when no session exists (so multiple
// messages collapse into one estimate). When a session exists, the message
// goes straight to the legacy single-message path which delegates to confirm.
// -------------------------------------------------------------------------
export async function processInboundWithDebounce(
  message: WhatsAppMessage,
  companyId: string,
  fromPhone: string,
  supabase: SupabaseClient
): Promise<void> {
  const ownerPhone = `+${fromPhone}`

  // UX feedback first — both paths benefit
  await markMessageAsRead(message.id).catch(() => undefined)
  await sendTypingIndicator(message.id).catch(() => undefined)

  if (await replyIfAccountBlocked(companyId, ownerPhone, supabase)) return

  // Agentic-send confirmation pending? (Phase 178 AGENT-01) — route through
  // the intent classifier immediately, exactly like the awaiting_confirm
  // branch below, bypassing debounce/batching entirely. This is NOT modeled
  // via whatsapp_sessions (independent of any estimate-draft session), so it
  // needs its own check here. resolvePendingByChannelRef never throws (fails
  // closed to null on any error) — safe against this file's existing test
  // mocks, none of which know about the agentic_send_confirmations table.
  // keep in sync with the twin check in processInboundMessage below.
  const pendingSend = await resolvePendingByChannelRef(supabase, companyId, ownerPhone)
  if (pendingSend) {
    return dispatchIntentRouter(message, null, companyId, ownerPhone, fromPhone)
  }

  // Check for active session — if found, skip debounce (confirmation flow)
  const { data: existingSession } = await supabase
    .from('whatsapp_sessions')
    .select('id, state, draft_project_id, draft_estimate_id')
    .eq('company_id', companyId)
    .eq('phone_number', ownerPhone)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .single()

  if (existingSession?.state === 'awaiting_confirm') {
    // Quick task 260603-lrf: dispatch the single message + session snapshot to
    // the intent router (Inngest) instead of the old canned reminder. The router
    // normalizes audio/photo→text and classifies CONFIRM_OR_CANCEL/EDIT/CREATE/
    // QUERY. Read receipt + typing already fired above, before this dispatch.
    return dispatchIntentRouter(
      message,
      existingSession as { id: string; state: string; draft_project_id: string | null; draft_estimate_id: string | null },
      companyId,
      ownerPhone,
      fromPhone,
    )
  }

  if (existingSession?.state === 'awaiting_details') {
    // The owner is supplying more detail for the SAME draft project.
    // Use the same rolling debounce so rapid multi-message bursts collapse into
    // one Inngest dispatch. After claiming the buffer, re-query the session
    // (still active — 30 min TTL) to recover draft_project_id.
    const pushedDetails = await pushToBuffer(fromPhone, message)
    if (!pushedDetails) {
      // Redis unavailable — fall back to immediate single-message dispatch
      return dispatchToExistingProject(
        [message],
        existingSession as { draft_project_id: string | null },
        companyId,
        ownerPhone,
        supabase,
      )
    }
    await debounceWait()
    await sendTypingIndicator(message.id).catch(() => undefined)
    const detailsBatch = await tryClaimBuffer(fromPhone, message.id)
    if (!detailsBatch) return  // Newer message is processing
    const { data: freshSession } = await supabase
      .from('whatsapp_sessions')
      .select('draft_project_id')
      .eq('company_id', companyId)
      .eq('phone_number', ownerPhone)
      .eq('state', 'awaiting_details')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .single()
    if (!freshSession?.draft_project_id) return
    return dispatchToExistingProject(
      detailsBatch.map((b) => b.message),
      freshSession,
      companyId,
      ownerPhone,
      supabase,
    )
  }

  // No session → debounce path
  const pushed = await pushToBuffer(fromPhone, message)
  if (!pushed) {
    // Redis unavailable — classify this single message via the intent router
    // (CREATE vs QUERY vs ...). Quick task 260603-lrf: standalone questions like
    // "qual o último estimate do cliente X" must reach the QUERY path even with
    // no active session, instead of always creating an estimate.
    return dispatchIntentRouter(message, null, companyId, ownerPhone, fromPhone)
  }

  // Wait for the debounce window. If a newer message arrives during the wait,
  // its own worker will become the winner and ours will exit silently below.
  await debounceWait()

  // Refresh typing indicator (the original one is expiring on Meta's side)
  await sendTypingIndicator(message.id)

  const batch = await tryClaimBuffer(fromPhone, message.id)
  if (!batch) return  // Someone newer is processing

  // A single message with no session → run the AI intent classifier so standalone
  // QUERY ("qual o último estimate do cliente X") is answered instead of creating
  // an estimate. A multi-message burst is a job description split across messages
  // → go straight to the batch CREATE path (preserves debounce-collapse behavior).
  if (batch.length === 1) {
    return dispatchIntentRouter(batch[0].message, null, companyId, ownerPhone, fromPhone)
  }
  await processInboundMessages(
    batch.map((b) => b.message),
    companyId,
    fromPhone,
    supabase
  )
}

// -------------------------------------------------------------------------
// Backwards-compat entry — calls processInboundWithDebounce internally.
// Kept so existing tests / direct callers don't break.
// -------------------------------------------------------------------------
export async function processInboundMessage(
  message: WhatsAppMessage,
  companyId: string,
  fromPhone: string,  // E.164 without leading +
  supabase: SupabaseClient
): Promise<void> {
  const ownerPhone = `+${fromPhone}`

  // 0. UX feedback: mark as read + show typing indicator (fire-and-forget)
  // These keep the user reassured during the 20-40s of AI work that follows.
  // Meta API failures are swallowed inside markMessageAsRead/sendTypingIndicator.
  await markMessageAsRead(message.id).catch(() => undefined)
  await sendTypingIndicator(message.id).catch(() => undefined)

  if (await replyIfAccountBlocked(companyId, ownerPhone, supabase)) return

  // Agentic-send confirmation pending? (Phase 178 AGENT-01) — route through
  // the intent classifier immediately, exactly like the awaiting_confirm
  // branch below, bypassing debounce/batching entirely. This is NOT modeled
  // via whatsapp_sessions (independent of any estimate-draft session), so it
  // needs its own check here. resolvePendingByChannelRef never throws (fails
  // closed to null on any error) — safe against this file's existing test
  // mocks, none of which know about the agentic_send_confirmations table.
  // keep in sync with the twin check in processInboundWithDebounce above.
  const pendingSend = await resolvePendingByChannelRef(supabase, companyId, ownerPhone)
  if (pendingSend) {
    return dispatchIntentRouter(message, null, companyId, ownerPhone, fromPhone)
  }

  // 1. Check for active awaiting_confirm session — Phase 43 handles confirm/cancel replies
  const { data: existingSession } = await supabase
    .from('whatsapp_sessions')
    .select('id, state, draft_project_id, draft_estimate_id')
    .eq('company_id', companyId)
    .eq('phone_number', ownerPhone)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .single()

  if (existingSession?.state === 'awaiting_confirm') {
    // Quick task 260603-lrf: route through the intent classifier (see twin in
    // processInboundWithDebounce). No more canned send/cancel reminder.
    return dispatchIntentRouter(
      message,
      existingSession as { id: string; state: string; draft_project_id: string | null; draft_estimate_id: string | null },
      companyId,
      ownerPhone,
      fromPhone,
    )
  }

  if (existingSession?.state === 'awaiting_details') {
    const pushedDetails = await pushToBuffer(fromPhone, message)
    if (!pushedDetails) {
      return dispatchToExistingProject(
        [message],
        existingSession as { draft_project_id: string | null },
        companyId,
        ownerPhone,
        supabase,
      )
    }
    await debounceWait()
    await sendTypingIndicator(message.id).catch(() => undefined)
    const detailsBatch = await tryClaimBuffer(fromPhone, message.id)
    if (!detailsBatch) return
    const { data: freshSession } = await supabase
      .from('whatsapp_sessions')
      .select('draft_project_id')
      .eq('company_id', companyId)
      .eq('phone_number', ownerPhone)
      .eq('state', 'awaiting_details')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .single()
    if (!freshSession?.draft_project_id) return
    return dispatchToExistingProject(
      detailsBatch.map((b) => b.message),
      freshSession,
      companyId,
      ownerPhone,
      supabase,
    )
  }

  // No session → process this single message directly (used by legacy paths and
  // by the Redis-unavailable fallback in processInboundWithDebounce)
  return processInboundMessages([message], companyId, fromPhone, supabase)
}

// -------------------------------------------------------------------------
// awaiting_confirm dispatch — Quick task 260603-lrf.
//
// Sends a single message + session snapshot to the intent-router Inngest job
// (whatsAppIntentRouterJob) via EVENT_WHATSAPP_INTENT. The heavy work
// (normalization + classifier LLM) runs off the Meta webhook ack path. Mirrors
// processInboundMessages' dynamic-import dispatch pattern. Idempotent via the
// wamid batchKey (`wa-intent-{messageId}`).
//
// ownerPhone carries the leading '+'; fromPhone does NOT (the shape
// processInboundMessages expects for the CREATE branch inside the router).
// -------------------------------------------------------------------------
async function dispatchIntentRouter(
  message: WhatsAppMessage,
  session: { id: string; state: string; draft_project_id: string | null; draft_estimate_id: string | null } | null,
  companyId: string,
  ownerPhone: string,
  fromPhone: string,
  senderUserId?: string | null,
  pendingSendId?: string | null,
  messages?: WhatsAppMessage[],
): Promise<void> {
  const batchKey = `wa-intent-${message.id}`
  const { inngest } = await import('@/lib/inngest/client')
  const { EVENT_WHATSAPP_INTENT } = await import('@/lib/inngest/events')
  await inngest.send({
    name: EVENT_WHATSAPP_INTENT,
    id: batchKey,
    data: {
      companyId,
      ownerPhone,
      fromPhone,
      message,
      ...(messages ? { messages } : {}),
      session,
      batchKey,
      ...(senderUserId !== undefined ? { senderUserId } : {}),
      ...(pendingSendId !== undefined ? { pendingSendId } : {}),
    },
  })
}

// -------------------------------------------------------------------------
// awaiting_details re-dispatch — Quick task 260529-lc0.
//
// When a session is in awaiting_details, the owner is supplying more detail for
// the SAME draft project. Re-dispatch EVENT_WHATSAPP_PROCESS with the existing
// draft_project_id so the worker accumulates context (recordings/photos) and
// regenerates. No new project, no debounce. Idempotent via the wamid batchKey.
//
// The entitlement gate is intentionally NOT re-checked here: the session only
// exists because the first processing (which did check entitlement) passed, and
// the owner is continuing the same conversation.
// -------------------------------------------------------------------------
async function dispatchToExistingProject(
  messages: WhatsAppMessage[],
  session: { draft_project_id: string | null },
  companyId: string,
  ownerPhone: string,
  supabase: SupabaseClient,
  context: DurableBatchContext = {},
): Promise<void> {
  if (!messages.length || !session.draft_project_id) return
  const allMessages = messages
  const kept = await screenBatchByPolicy(allMessages, supabase, companyId, ownerPhone)
  if (!kept.length) return
  const lastMessageId = allMessages[allMessages.length - 1].id
  const batchKey = context.batchKey ?? `wa-batch-${lastMessageId}`
  const { inngest } = await import('@/lib/inngest/client')
  const { EVENT_WHATSAPP_PROCESS } = await import('@/lib/inngest/events')
  await inngest.send({
    name: EVENT_WHATSAPP_PROCESS,
    id: batchKey,
    data: {
      companyId,
      projectId: session.draft_project_id, // SAME project — accumulate context
      ownerPhone,
      messages: kept,
      batchKey,
      ...(context.senderUserId !== undefined ? { senderUserId: context.senderUserId } : {}),
    },
  })
}

// -------------------------------------------------------------------------
// Multi-message processor — Phase 67 refactor: dispatch only.
//
// Pre-flight (cheap, <1s):
//   - Entitlement check (free tier rejection — never creates orphan drafts)
//   - Draft project creation (provides a stable project_id for the worker)
//
// Dispatch: ONE Inngest event per batch. The whatsAppProcessJob function
// (Plan 67-02) does Whisper / Vision / generate-estimate / session create /
// confirmation reply inside step.run blocks — checkpointed and retriable.
//
// Idempotency: event id = `wa-batch-{lastMessageId}`. lastMessageId is the
// Meta wamid, globally unique, so duplicate webhook redeliveries collapse
// to one Inngest run via two layers: event-level id + function-level
// idempotency: 'event.data.batchKey'.
// -------------------------------------------------------------------------
export async function processInboundMessages(
  messages: WhatsAppMessage[],
  companyId: string,
  fromPhone: string,
  supabase: SupabaseClient,
  context: DurableBatchContext = {},
): Promise<void> {
  if (messages.length === 0) return
  const ownerPhone = `+${fromPhone}`

  if (!hasWhatsAppReplyAdmission(companyId, ownerPhone) && !(await getWhatsAppPlan(companyId)).allowed) {
    await replyWhatsAppAdmissionDenied(companyId, ownerPhone, supabase, 'plan')
    return
  }

  // Phase 4: per-type policy (drops stickers/reactions, answers video/documents/unknown once).
  const allInbound = messages
  messages = await screenBatchByPolicy(allInbound, supabase, companyId, ownerPhone)
  if (messages.length === 0) return

  // Billing v2 credit gate — mirrors the web generate route: a spent balance
  // blocks the (expensive) WhatsApp estimate-creation pipeline BEFORE any draft
  // or media ingest. BYOK bypass + the enforcement flag live inside checkCredits.
  // Fail closed: an unreadable balance is not "allowed" (see
  // replyCreditCheckUnavailable) - the batch is answered and nothing dispatches.
  const credit = await checkCredits(supabase, companyId, await getEstimatedCredits('estimate'), {
    failClosed: true,
  })
  if (credit.unavailable) {
    await replyCreditCheckUnavailable(companyId, ownerPhone, supabase)
    return
  }
  if (!credit.allowed) {
    const blockedState = await creditBlockState(companyId, 'estimate')
    if (blockedState === 'unavailable') {
      await replyCreditCheckUnavailable(companyId, ownerPhone, supabase)
      return
    }
    const body = creditBlockMessage(blockedState)
    const wamid = await sendWhatsAppMessage(
      ownerPhone,
      { type: 'text', text: { body } },
      { companyId, purpose: 'bot_reply', billable: false }
    )
    logOutboundMessage(supabase, {
      companyId,
      contactPhone: ownerPhone,
      body,
      msgType: 'text',
      waMessageId: wamid,
      status: 'sent',
    }).catch(() => undefined)
    return
  }

  const lastMessageId = messages[messages.length - 1].id
  const batchKey = context.batchKey ?? `wa-batch-${lastMessageId}`
  const stableProjectId = batchProjectId(companyId, batchKey)

  // Create a single draft project for the entire batch (cheap, <1s).
  // Keep here (not in Inngest function) so the dispatch payload references
  // a real projectId — easier debugging and the project_id is needed by
  // the per-message step.run blocks for correlation.
  const placeholderName = `${PLACEHOLDER_PREFIX}WhatsApp`
  let { data: project, error: projectError } = await supabase
    .from('projects')
    .insert({
      id: stableProjectId,
      company_id: companyId,
      client_id: null,
      name: placeholderName,
      project_type: null,
      input_mode: null,
      status: 'draft',
      target_budget: null,
      total: 0,
    })
    .select('id')
    .single()

  if (projectError?.code === '23505') {
    const existing = await supabase.from('projects').select('id').eq('id', stableProjectId)
      .eq('company_id', companyId).single()
    project = existing.data
    projectError = existing.error
  }

  if (projectError || !project) {
    console.error('[WhatsApp] Failed to create project:', projectError)
    throw new Error('WhatsApp draft project persistence failed')
  }
  const projectId = (project as { id: string }).id
  console.info('[WhatsApp] draft project created for inbound batch', {
    companyId,
    projectId,
    messageCount: messages.length,
    lastMessageId,
  })

  // Dispatch the whole batch to Inngest. ONE event for the entire batch —
  // simpler than per-message events because the Inngest function already
  // iterates over messages with one step.run per message (Plan 67-02 design).
  // Idempotency: lastMessageId is unique per Meta system (wamid), so
  // duplicate webhook redeliveries collapse to ONE Inngest run.
  const { inngest } = await import('@/lib/inngest/client')
  const { EVENT_WHATSAPP_PROCESS } = await import('@/lib/inngest/events')

  await inngest.send({
    name: EVENT_WHATSAPP_PROCESS,
    id: batchKey,
    data: {
      companyId,
      projectId,
      ownerPhone,
      messages,
      batchKey,
      ...(context.normalizedMedia ? { normalizedMedia: context.normalizedMedia } : {}),
      ...(context.senderUserId !== undefined ? { senderUserId: context.senderUserId } : {}),
    },
  })
  console.info('[WhatsApp] inbound batch dispatched to Inngest', {
    companyId,
    projectId,
    batchKey,
  })

  // Phase 77 NOTIF-04: in-app notification for inbound WhatsApp.
  // Dedupe by lastMessageId (Meta wamid is globally unique → webhook retries
  // collapse to a single notification).
  try {
    const { notify } = await import('@/lib/notifications/dispatch')
    const { buildNotificationCopy } = await import('@/lib/notifications/copy')
    const ctx = {
      whatsappFrom: ownerPhone,
    }
    const copy = buildNotificationCopy('whatsapp.inbound', ctx)
    const { data: companyOwner } = await supabase
      .from('companies')
      .select('user_id')
      .eq('id', companyId)
      .single()
    void notify({
      companyId,
      userId: (companyOwner as { user_id?: string | null } | null)?.user_id ?? null,
      eventType: 'whatsapp.inbound',
      title: copy.title,
      body: copy.body,
      linkUrl: `/projects/${projectId}`,
      resourceType: 'whatsapp_message',
      resourceId: lastMessageId,
      metadata: { dedupe_key: `wa-${lastMessageId}` },
      copyContext: ctx,
    })
  } catch {
    /* best-effort */
  }
  // Returns immediately — webhook ack closes the loop on Meta in <1s.
  // The whatsAppProcessJob Inngest function (Plan 67-02) does the rest:
  // per-message Whisper/Vision/save + generate-estimate + confirm reply.
}
