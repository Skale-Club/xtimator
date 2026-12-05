/**
 * Quick task 260603-lrf — Task 2.
 *
 * AI intent router for EVERY inbound WhatsApp message (any session state).
 *
 * Replaces the rigid send/cancel gate in handler.ts that rejected mid-confirm
 * audio/photo with a canned "reply send or cancel". The flow:
 *
 *   normalize → loadHistory → classify (OpenRouter via makeWhatsAppLLM) → dispatch
 *
 * The normalized text + session context + recent conversation history are
 * classified into a fixed intent label and routed to the matching flow:
 *
 *   CONFIRM_OR_CANCEL → processConfirmationReply   (text path)
 *   EDIT              → runConfirmationAgent        (edit a pending draft)
 *   CREATE            → processInboundMessages (existing draft remains recoverable)
 *   QUERY             → ReAct agent with company-scoped makeQueryTools
 *
 * SECURITY (T-lrf-01/02): the classifier output is constrained to a fixed label
 * set; any unrecognized output asks the owner to clarify. QUERY tools are scoped to the trusted
 * companyId resolved upstream; the LLM never supplies a tenant.
 */
import { createReactAgent } from '@langchain/langgraph/prebuilt'
import { makeWhatsAppLLM } from '@/lib/whatsapp/llm'
import {
  HumanMessage,
  AIMessage,
  SystemMessage,
  type BaseMessage,
} from '@langchain/core/messages'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { WhatsAppMessage } from '@/lib/whatsapp/types'
import { normalizeMessage, type NormalizeResult } from '@/lib/whatsapp/normalize'
import {
  classifyInboundMessage,
  policyReplyText,
  tooLargeReplyKey,
  type PolicyReplyKey,
} from '@/lib/whatsapp/message-policy'
import { resolveOwnerLanguage } from '@/lib/whatsapp/owner-language'
import { processConfirmationReply } from '@/lib/whatsapp/confirm'
import { runConfirmationAgent } from '@/lib/whatsapp/agent'
import { estimateReplyAuthorization, isRetryDeliveryReply, resumePartialDelivery, type Session } from '@/lib/whatsapp/session-commands'
import { processInboundMessages } from '@/lib/whatsapp/handler'
import { makeQueryTools } from '@/lib/whatsapp/query-tools'
import { makeManageTools } from '@/lib/whatsapp/manage-tools'
import { sendWhatsAppMessage } from '@/lib/whatsapp/client'
import { logOutboundMessage } from '@/lib/whatsapp/conversations'
import { splitReply } from '@/lib/whatsapp/split-reply'
import { createCostMeter, type WhatsAppCostMeter } from '@/lib/whatsapp/cost-meter'
import { settleWhatsAppChat } from '@/lib/whatsapp/credits'
import { askKnowledge } from '@/lib/agent-tools/ask-knowledge'
import {
  resolvePendingByChannelRef,
  interpretConfirmationReply,
  explainSendGateRefusal,
} from '@/lib/notifications/agentic-send-confirm'
import { confirmSendByChannelRef, cancelSendByChannelRef } from '@/lib/agent-tools'

const HISTORY_LIMIT = 20

export type Intent =
  | 'CONFIRM_OR_CANCEL'
  | 'EDIT'
  | 'CREATE'
  | 'QUERY'
  | 'KNOWLEDGE'
  | 'MANAGE'

export interface RouteInput {
  companyId: string
  ownerPhone: string // E.164 WITH '+'
  fromPhone: string // E.164 WITHOUT '+'
  message: WhatsAppMessage
  messages?: WhatsAppMessage[]
  batchKey?: string
  senderUserId?: string | null
  pendingSendId?: string | null
  session: Session | null
  supabase: SupabaseClient
}

// ---------------------------------------------------------------------------
// Conversation history (same query shape as agent.ts loadConversationHistory)
// ---------------------------------------------------------------------------

async function loadConversationHistory(
  supabase: SupabaseClient,
  companyId: string,
  ownerPhone: string
): Promise<BaseMessage[]> {
  const { data: conv } = await supabase
    .from('whatsapp_conversations')
    .select('id')
    .eq('company_id', companyId)
    .eq('contact_phone', ownerPhone)
    .maybeSingle()

  if (!conv) return []

  const { data: rows } = await supabase
    .from('whatsapp_messages')
    .select('direction, body, msg_type')
    .eq('conversation_id', (conv as { id: string }).id)
    .order('created_at', { ascending: false })
    .limit(HISTORY_LIMIT)

  if (!rows || rows.length === 0) return []

  return (rows as Array<{ direction: string; body: string | null; msg_type: string }>)
    .reverse()
    .map((row) => {
      const text = row.body ?? `[${row.msg_type}]`
      return row.direction === 'inbound' ? new HumanMessage(text) : new AIMessage(text)
    })
}

// ---------------------------------------------------------------------------
// Classifier
// ---------------------------------------------------------------------------

function parseIntent(raw: string): Intent | null {
  const label = raw.trim().toUpperCase()
  switch (label) {
    case 'CONFIRM_OR_CANCEL':
    case 'EDIT':
    case 'CREATE':
    case 'QUERY':
    case 'KNOWLEDGE':
    case 'MANAGE':
      return label
    default:
      return null
  }
}

function extractAIText(messages: BaseMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg._getType() !== 'ai') continue
    const content = msg.content
    if (typeof content === 'string' && content.trim()) return content.trim()
  }
  return null
}

async function sendOwnerReply(
  input: RouteInput,
  body: string,
  billable = true,
): Promise<void> {
  const wamid = await sendWhatsAppMessage(
    input.ownerPhone,
    { type: 'text', text: { body } },
    { companyId: input.companyId, purpose: 'bot_reply', billable }
  )
  if (!wamid) return
  logOutboundMessage(input.supabase, {
    companyId: input.companyId,
    contactPhone: input.ownerPhone,
    body,
    msgType: 'text',
    waMessageId: wamid,
    status: 'sent',
  }).catch(() => undefined)
}

// Send a multi-part reply as ordered, sequential WhatsApp messages so a long
// answer arrives as several short bubbles instead of one wall of text. Mirrors
// sendOwnerReply's fire-and-forget logging for each chunk.
async function sendOwnerReplyChunks(
  input: RouteInput,
  chunks: string[]
): Promise<void> {
  for (const chunk of chunks) {
    const wamid = await sendWhatsAppMessage(
      input.ownerPhone,
      { type: 'text', text: { body: chunk } },
      { companyId: input.companyId, purpose: 'bot_reply', billable: true }
    )
    if (!wamid) return
    logOutboundMessage(input.supabase, {
      companyId: input.companyId,
      contactPhone: input.ownerPhone,
      body: chunk,
      msgType: 'text',
      waMessageId: wamid,
      status: 'sent',
    }).catch(() => undefined)
  }
}

async function classify(
  companyId: string,
  normalizedText: string,
  session: Session | null,
  history: BaseMessage[],
  meter?: WhatsAppCostMeter,
  hasAttachedJobMedia = false,
): Promise<Intent | null> {
  const sessionState = session?.state ?? 'none'
  const hasDraft = Boolean(session?.draft_estimate_id)

  const systemPrompt = `You are an intent classifier for a contractor's WhatsApp estimating assistant.

Current session state: ${sessionState}
A pending estimate draft awaiting confirmation: ${hasDraft ? 'YES' : 'NO'}
The latest request includes separate job audio or photo attachments: ${hasAttachedJobMedia ? 'YES' : 'NO'}

Classify the owner's latest message into EXACTLY ONE of these labels. Reply with ONLY the label, nothing else:

- CONFIRM_OR_CANCEL: the owner wants to SEND/deliver or DISCARD/cancel the pending draft. Only valid when the session is awaiting_confirm.
- EDIT: the owner wants to CHANGE a field of the pending draft (total, timeline, client, summary, payment terms). Only valid when the session is awaiting_confirm.
- CREATE: the owner describes a new job in enough detail to start an estimate, or submits job media to use as scope (for example, "here are the photos from this visit" with attached photos). A lack of an active session is not a request to create a job.
- QUERY: a QUESTION about EXISTING data ("qual o ultimo estimate do cliente X", "status do projeto Y", "quanto ficou o orcamento do Joao", "what's the latest quote for Maria").
- KNOWLEDGE: a trade HOW-TO / process / best-practice question that does NOT depend on this company's own data ("how do I pre-treat a pet stain?", "what's the correct order for pressure-washing a deck?", "como faço a remoção de odor de pet em carpete?").
- MANAGE: the owner wants to SAVE something to their account — ADD a service/price to their price book ("add sofa cleaning for $180", "cadastra limpeza de sofá 180"), or REMEMBER a rule/preference for future estimates ("we always charge a $50 minimum", "lembra que não fazemos janela externa"), or MESSAGE a client (send/text/email them something, e.g. "text Sarah that we're running a day late", "email John his invoice reminder"). This WRITES data; only route here for explicit add/save/remember/message requests, NOT questions.
- CLARIFY: a greeting, uncertain intent, or a request for a quote without scope. Also use CLARIFY when one batch mixes a new job request with an independent question or account action.

DISAMBIGUATION — QUERY vs KNOWLEDGE (decide carefully):
- QUERY = a question about THIS company's OWN records: its estimates, clients, projects, or its own price book ("what did I quote Maria?", "what's my price for window cleaning?").
- KNOWLEDGE = generic trade know-how / process that any contractor in this trade would ask, independent of this company's data.
- Ambiguous "how should I price X?": prefer QUERY if it references THIS company's price book / past jobs; prefer KNOWLEDGE if it's a generic best-practice question.

Use the recent conversation history for context. Reply with ONLY one of: CONFIRM_OR_CANCEL, EDIT, CREATE, QUERY, KNOWLEDGE, MANAGE, CLARIFY.`

  const model = await makeWhatsAppLLM(companyId, 'classify', meter)

  const result = await model.invoke([
    new SystemMessage(systemPrompt),
    ...history,
    new HumanMessage(normalizedText),
  ])

  const content = result.content
  const raw = typeof content === 'string' ? content : content.length === 1
    && typeof content[0] === 'object' && content[0]?.type === 'text'
    && typeof content[0].text === 'string' ? content[0].text : ''
  return parseIntent(raw)
}

const ROUTING_REPLIES = {
  en: {
    retry: 'I could not process that message. Please try again in a moment.',
    clarify: 'Could you tell me what you want to do with the estimate or describe the new job?',
    noDraft: 'There is no estimate waiting for confirmation here. Open your estimates in the app or describe a new job.',
    staleSend: 'That message confirmation is no longer current. Review your latest draft before replying.',
  },
  pt: {
    retry: 'Não consegui processar sua mensagem. Tente novamente em instantes.',
    clarify: 'Você pode dizer o que quer fazer com o orçamento ou descrever o novo serviço?',
    noDraft: 'Não há nenhum orçamento aguardando confirmação aqui. Abra seus orçamentos no app ou descreva um novo serviço.',
    staleSend: 'A confirmação dessa mensagem mudou ou expirou. Confira o rascunho mais recente antes de responder.',
  },
  es: {
    retry: 'No pude procesar tu mensaje. Inténtalo de nuevo en un momento.',
    clarify: '¿Puedes decirme qué quieres hacer con el presupuesto o describir el nuevo trabajo?',
    noDraft: 'No hay ningún presupuesto pendiente de confirmación aquí. Abre tus presupuestos en la app o describe un nuevo trabajo.',
    staleSend: 'La confirmación de ese mensaje cambió o venció. Revisa el último borrador antes de responder.',
  },
}

async function replyRouting(input: RouteInput, key: keyof typeof ROUTING_REPLIES.en): Promise<void> {
  const language = await resolveOwnerLanguage(input.supabase, input.companyId)
  await sendOwnerReply(input, ROUTING_REPLIES[language][key])
}

// ---------------------------------------------------------------------------
// QUERY dispatch — ReAct agent over company-scoped read-only tools
// ---------------------------------------------------------------------------

// Build a compact, human-readable profile block from whatever company fields
// are present. Null/empty fields are skipped. Never throws.
function buildCompanyProfileBlock(
  company: {
    name?: string | null
    owner_name?: string | null
    phone?: string | null
    email?: string | null
    website?: string | null
  } | null
): string {
  const lines: string[] = []
  if (company?.name) lines.push(`- Business name: ${company.name}`)
  if (company?.owner_name) lines.push(`- Owner: ${company.owner_name}`)
  if (company?.phone) lines.push(`- Phone: ${company.phone}`)
  if (company?.email) lines.push(`- Email: ${company.email}`)
  if (company?.website) lines.push(`- Website: ${company.website}`)
  return lines.length > 0 ? lines.join('\n') : '- (no additional profile on file)'
}

async function dispatchQuery(
  input: RouteInput,
  normalizedText: string,
  meter?: WhatsAppCostMeter
): Promise<void> {
  // Fetch the resolved company's profile (scoped to the trusted companyId).
  // Reuse input.supabase — already a service client (same as query-tools). The
  // LLM's only grounding is this profile + tool results; missing row degrades
  // gracefully and never throws.
  const { data: company } = await input.supabase
    .from('companies')
    .select('name, owner_name, phone, email, website')
    .eq('id', input.companyId)
    .maybeSingle()

  const profile = company as {
    name?: string | null
    owner_name?: string | null
    phone?: string | null
    email?: string | null
    website?: string | null
  } | null
  const companyName = (profile?.name as string) || 'this business'
  const companyProfileBlock = buildCompanyProfileBlock(profile)

  const tools = makeQueryTools(input.companyId, input.supabase)
  const llm = await makeWhatsAppLLM(input.companyId, 'chat', meter)

  // T-mk4-01/02: this prompt only REINFORCES single-tenant isolation in natural
  // language. The actual isolation control is the companyId closure inside
  // makeQueryTools — no tool schema accepts a tenant, so the LLM cannot switch
  // companies even under prompt injection.
  const systemPrompt = `You are Xtimator AI, the Xtimator assistant for ${companyName}, helping this business owner over WhatsApp. If asked who or what you are, introduce yourself as Xtimator AI.

WHO YOU ARE TALKING TO
- This conversation belongs to ONE company: ${companyName}. The person messaging is verified by their registered phone number.
- You can ONLY see and talk about this company's data. You have no access to any other company, customer, or account. Never reference, compare to, or reveal anything outside this company.
- If asked about another business or data you don't have, say you can only help with this company.

WHAT YOU KNOW (your only source of truth)
- Everything you answer MUST come from the company profile below and the data returned by your tools. That is all you know.
${companyProfileBlock}

HARD RULES — NEVER BREAK
1. NEVER invent, guess, or assume information. If it is not in the company profile or a tool result, you do not know it.
2. If the answer isn't available, say so plainly and offer what you CAN help with.
3. Never make up prices, dates, client names, totals, or policies. Quote only exact values from tool results.
4. Never expose internal IDs or another company's information.
5. Stay on topic: this company's estimates, quotes, services, pricing, clients, projects.

HOW TO REPLY
- Be short, warm, and human. Reply in the SAME language the user writes in.
- Keep each message to 1-3 short sentences. No long walls of text.
- If the answer needs several points, separate them with a blank line so they can be sent as multiple short messages.
- Lead with the answer; add a short follow-up question only when it helps.
- For numbers/prices/dates, state them exactly as they appear in tool results.

WHEN UNSURE
- Don't bluff. Briefly say what you don't have, then suggest the closest thing you CAN do.`

  const agent = createReactAgent({ llm, tools })
  const result = await agent.invoke({
    messages: [new SystemMessage(systemPrompt), new HumanMessage(normalizedText)],
  })

  const aiText = extractAIText((result as { messages: BaseMessage[] }).messages)
  const fallback = "I couldn't find an answer to that."
  let chunks = splitReply(aiText ?? fallback)
  if (chunks.length === 0) chunks = [fallback]
  await sendOwnerReplyChunks(input, chunks)
}

// ---------------------------------------------------------------------------
// KNOWLEDGE dispatch — channel-neutral RAG answer over the industry KB + overlay
// ---------------------------------------------------------------------------

async function dispatchKnowledge(
  input: RouteInput,
  normalizedText: string
): Promise<void> {
  // Read the resolved company's industries[] (+ language) with the trusted
  // service client — same posture as dispatchQuery's company read. industries[]
  // is the retrieval scope; it is CALLER-SUPPLIED to answer(), NEVER from the LLM.
  const { data: company } = await input.supabase
    .from('companies')
    .select('industries, default_estimate_language')
    .eq('id', input.companyId)
    .maybeSingle()

  const industries =
    (company as { industries?: string[] | null } | null)?.industries ?? []
  const lang = (company as { default_estimate_language?: string | null } | null)
    ?.default_estimate_language
  const language =
    lang === 'pt' || lang === 'es' || lang === 'en' ? lang : undefined

  // askKnowledge() (over answer()) NEVER throws — returns a safe FALLBACK
  // string on any failure. companyId scopes the optional company overlay;
  // industries[] scopes the shared industry KB. retrieve() merges both inside
  // the RPC.
  const text = await askKnowledge(normalizedText, {
    industries,
    companyId: input.companyId,
    language,
  })

  const fallback = "I couldn't find an answer to that."
  let chunks = splitReply(text)
  if (chunks.length === 0) chunks = [fallback]
  await sendOwnerReplyChunks(input, chunks)
}

// ---------------------------------------------------------------------------
// MANAGE dispatch — ReAct agent over company-scoped WRITE tools (add service /
// remember knowledge). Immediate-write, mirroring the field-edit tools.
// ---------------------------------------------------------------------------

async function dispatchManage(
  input: RouteInput,
  normalizedText: string,
  meter?: WhatsAppCostMeter
): Promise<void> {
  // companyId is the trusted closure inside makeManageTools — no tool schema
  // accepts a tenant, so untrusted message text can never switch companies.
  // ownerPhone is likewise a trusted closure — the channelRef any draft binds to.
  const tools = makeManageTools(input.companyId, input.supabase, input.ownerPhone)
  const llm = await makeWhatsAppLLM(input.companyId, 'chat', meter)

  const systemPrompt = `You are Xtimator AI, the Xtimator assistant helping a service-business owner over WhatsApp manage their own account. If asked who or what you are, introduce yourself as Xtimator AI.

The owner wants to either ADD a service to their price book, SAVE a rule/preference for future estimates, or MESSAGE a client. Use the tools to do exactly what they asked:
- add_service: register a fixed-price service (needs a name and a price).
- add_knowledge: remember a company rule, price, or preference.
- draft_customer_message: prepare a text or email to an existing client. This does NOT send it — it only prepares a draft the owner must separately confirm on their next message. Never tell the owner the message was "sent"; say it is "ready" or "drafted" and ask them to confirm.
- get_latest_estimate_for_client: look up a client's latest estimate total. ALWAYS call this before including a dollar amount in a drafted message — never invent or recall a price from memory.

RULES
- Only act on what the owner clearly stated. If a required detail is missing (e.g. a price for a service, or which client to message), ask ONE short question instead of guessing — do NOT invent values.
- After saving or drafting, relay the tool's own confirmation text back to the owner as-is (it already contains the exact detail they need to see) — do not paraphrase or shorten it.
- Reply in the SAME language the owner writes in. Keep it to 1-2 short sentences, except when relaying a draft_customer_message confirmation, which must be passed through in full.`

  const agent = createReactAgent({ llm, tools })
  const result = await agent.invoke({
    messages: [new SystemMessage(systemPrompt), new HumanMessage(normalizedText)],
  })

  const aiText = extractAIText((result as { messages: BaseMessage[] }).messages)
  const fallback = "I couldn't do that just now. Please try again."
  let chunks = splitReply(aiText ?? fallback)
  if (chunks.length === 0) chunks = [fallback]
  await sendOwnerReplyChunks(input, chunks)
}

// ---------------------------------------------------------------------------
// Pending agentic-send confirmation — Phase 178 Plan 03 (AGENT-01).
//
// A pending row means the owner was already shown an exact-echo draft
// (lib/whatsapp/manage-tools.ts draft_customer_message) and this is their
// NEXT distinct reply. Interprets confirm/cancel/unclear deterministically
// (no LLM) and NEVER throws — mirrors the never-reply-regression discipline
// every other dispatch* function in this file already follows, so a bug here
// can never leave the owner without a reply.
//
// PRIORITY NOTE: this pre-check runs in classifyAndRoute BEFORE
// loadConversationHistory/classify, so if an owner somehow has BOTH a
// pending agentic-send confirmation AND an awaiting_confirm estimate-draft
// session active at once, the agentic-send confirmation always resolves
// first (see also the twin pre-check in handler.ts, which runs even earlier
// and short-circuits before the whatsapp_sessions query is even consulted).
// This is intentional: a "yes"/"no" reply that answers a message-send
// confirmation must never be swallowed by the (unrelated) estimate flow.
// ---------------------------------------------------------------------------
async function dispatchPendingSendReply(
  input: RouteInput,
  pendingId: string,
  normalizedText: string,
): Promise<void> {
  try {
    const verdict = interpretConfirmationReply(normalizedText)
    if (verdict === 'cancel') {
      const result = await cancelSendByChannelRef(input.supabase, input.companyId, input.ownerPhone, pendingId)
      if (result.ok) await sendOwnerReply(input, "Okay, I won't send that.")
      else await replyRouting(input, 'staleSend')
      return
    }
    if (verdict === 'unclear') {
      await sendOwnerReply(
        input,
        'Still waiting on your OK — reply YES to send it, or NO to cancel.'
      )
      return
    }
    const result = await confirmSendByChannelRef(input.supabase, input.companyId, input.ownerPhone, pendingId)
    if (result.error === 'not_found' || result.error === 'already_processed') {
      await replyRouting(input, 'staleSend')
      return
    }
    await sendOwnerReply(input, result.ok ? 'Sent!' : explainSendGateRefusal(result.error))
  } catch (err) {
    console.error('[WhatsApp] agentic-send confirmation dispatch failed', err)
    await sendOwnerReply(input, "Sorry, something went wrong confirming that — please try again.")
  }
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function classifyAndRoute(input: RouteInput): Promise<void> {
  // Phase 2a: every LangChain call this message triggers (intent classifier + the
  // edit / QUERY / MANAGE agent) reports its real cost into ONE meter, settled in
  // `finally` as a single 'chat' cost row + debit keyed on the wamid. Messages that
  // never reach an LLM (pending-send reply, text-less media) settle nothing. The
  // welcome message, the unknown-sender reply and client (non-owner) messages
  // never reach this function at all.
  const meter = createCostMeter()
  try {
    await routeInbound(input, meter)
  } finally {
    await settleWhatsAppChat({ companyId: input.companyId, wamid: input.message.id, meter })
  }
}

async function routeInbound(input: RouteInput, meter: WhatsAppCostMeter): Promise<void> {
  const { companyId, ownerPhone, message, session, supabase } = input

  // 0. Per-type policy (lib/whatsapp/message-policy.ts) — identical to the batch and
  // awaiting-details paths. Stickers/reactions: no reply, no AI, no cost. Video,
  // documents and unknown types: one short localized reply.
  const decision = classifyInboundMessage(message)
  if (decision.action === 'ignore') {
    console.info('[WhatsApp] inbound message ignored by policy', { reason: decision.reason })
    return
  }
  const replyPolicy = async (key: PolicyReplyKey): Promise<void> => {
    const language = await resolveOwnerLanguage(supabase, companyId)
    await sendOwnerReply(input, policyReplyText(key, language), false)
  }
  if (decision.action === 'reply_unsupported' && decision.reply) {
    await replyPolicy(decision.reply)
    return
  }

  // 1. Normalize (audio→transcript, photo→analysis, text/location/contact/button→as-is). Never throws.
  const normalized: NormalizeResult = await normalizeMessage(message, companyId, supabase)
  if (!normalized.ok || !normalized.text) {
    if (normalized.reason === 'photo_plan_required' || normalized.reason === 'unavailable') {
      await replyPolicy(normalized.reason === 'photo_plan_required' ? 'photo_plan_required' : 'try_again')
      return
    }
    const kind = normalized.kind === 'audio' ? 'audio' : normalized.kind === 'photo' ? 'image' : null
    const key: PolicyReplyKey =
      normalized.reason === 'too_large' && kind
        ? tooLargeReplyKey(kind)
        : normalized.kind === 'audio'
          ? 'audio_unreadable'
          : normalized.kind === 'photo'
            ? 'photo_unreadable'
            : 'unknown_unsupported'
    await replyPolicy(key)
    return
  }

  // Media descriptions and shared data cannot authorize a customer delivery.
  const authoredReply = message.type === 'text' || message.type === 'interactive'
    || message.type === 'button' || message.type === 'audio'

  // Bind the reply to the pending draft observed by durable ingress. In
  // particular, a captured null cannot confirm a draft created after ingress.
  const pendingSend = await resolvePendingByChannelRef(supabase, companyId, ownerPhone, {
    throwOnError: input.pendingSendId !== undefined,
  })
  if (input.pendingSendId !== undefined && input.pendingSendId !== (pendingSend?.id ?? null)) {
    await replyRouting(input, 'staleSend')
    return
  }
  if (input.pendingSendId !== undefined && message.type === 'text' &&
      !input.messages && isRetryDeliveryReply(normalized.text)) {
    if (pendingSend) {
      await replyRouting(input, 'clarify')
      return
    }
    const recovered = await resumePartialDelivery(supabase, companyId, ownerPhone, input.senderUserId)
    if (!recovered) {
      await replyRouting(input, 'noDraft')
      return
    }
    // A retry request locates a pending channel. A fresh standalone SEND
    // authorizes the newly presented review, even if an older review exists.
    await runConfirmationAgent('SEND', { ...recovered, review_generation: null },
      companyId, ownerPhone, supabase, meter, message.id, true, input.senderUserId)
    return
  }

  if (pendingSend) {
    await dispatchPendingSendReply(input, pendingSend.id, authoredReply ? normalized.text : '')
    return
  }

  if (session?.state === 'awaiting_confirm' && authoredReply && estimateReplyAuthorization(normalized.text)) {
    await processConfirmationReply(normalized.text, session, companyId, ownerPhone, supabase, meter, message.id, true, input.senderUserId)
    return
  }
  if (!session && input.pendingSendId !== undefined && authoredReply && estimateReplyAuthorization(normalized.text)) {
    // A delayed standalone reply is not a new job, and cannot acquire a draft
    // created after its signed send time through classification.
    await replyRouting(input, 'noDraft')
    return
  }

  let intent: Intent | null
  try {
    const history = await loadConversationHistory(supabase, companyId, ownerPhone)
    const hasAttachedJobMedia = input.messages?.some(({ type }) => type === 'audio' || type === 'image')
    intent = await classify(companyId, normalized.text, session, history, meter, hasAttachedJobMedia)
  } catch (err) {
    console.error('[WhatsApp] intent classification failed', err)
    await replyRouting(input, 'retry')
    return
  }
  if (!intent) {
    await replyRouting(input, 'clarify')
    return
  }

  // 4. Dispatch to the existing flow.
  switch (intent) {
    case 'CONFIRM_OR_CANCEL': {
      if (session?.state === 'awaiting_confirm') {
        await processConfirmationReply(
          normalized.text,
          session,
          companyId,
          ownerPhone,
          supabase,
          meter,
          message.id,
          authoredReply,
          input.senderUserId,
        )
        return
      }
      await replyRouting(input, 'noDraft')
      return
    }
    case 'EDIT': {
      if (session?.state === 'awaiting_confirm') {
        await runConfirmationAgent(normalized.text, session, companyId, ownerPhone, supabase, meter, message.id, authoredReply, input.senderUserId)
        return
      }
      await replyRouting(input, 'noDraft')
      return
    }
    case 'QUERY': {
      await dispatchQuery(input, normalized.text, meter)
      return
    }
    case 'KNOWLEDGE': {
      await dispatchKnowledge(input, normalized.text)
      return
    }
    case 'MANAGE': {
      await dispatchManage(input, normalized.text, meter)
      return
    }
    case 'CREATE': {
      // Leave the existing confirmation active during billing, queue dispatch,
      // and generation. The replacement is installed by the estimate adapter.
      const messages = input.messages ?? [message]
      if (input.batchKey || input.senderUserId) {
        const kind = normalized.kind
        await processInboundMessages(messages, companyId, input.fromPhone, supabase, {
          batchKey: input.batchKey,
          senderUserId: input.senderUserId,
          ...((kind === 'photo' || kind === 'audio') ? {
            normalizedMedia: { messageId: message.id, kind, text: normalized.text },
          } : {}),
        })
      } else {
        await processInboundMessages(messages, companyId, input.fromPhone, supabase)
      }
      return
    }
  }

}
