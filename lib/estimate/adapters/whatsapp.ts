/**
 * lib/estimate/adapters/whatsapp.ts
 *
 * WhatsApp ChannelAdapter (Phase 94, ENGINE-02 / CHAN-01).
 *
 * This is the ONLY place WhatsApp-specific estimate-graph code lives after the
 * canonical-graph extraction. It is a CLOSURE-FACTORY mirroring
 * makeQueryTools(companyId, supabase) — companyId / ownerPhone are captured in
 * the closure and are NEVER graph-input fields (the T-lrf-01 multi-tenant
 * isolation invariant). The returned ChannelAdapter exposes ONLY the three edge
 * behaviors the shared core injects: ingest / finalize / onError.
 *
 * What was relocated VERBATIM from lib/whatsapp/estimate-graph.ts:
 *   - ingest:   the supervisor → Send[] fan-out → processMessage (text/audio/
 *               image download + transcribe/vision + storage upload + recordings/
 *               photos inserts, never re-throw → mediaResults ok:false) → gather
 *               convergence → the has-usable-input precondition (mediaResults.some
 *               (ok)). The Send fan-out + the commutative mediaResults reducer
 *               (D-08) live HERE because they are WhatsApp inbound-media specific.
 *   - finalize: branch on state.isVague — askDetails (revertVagueEstimate +
 *               awaiting_details session + buildAskDetailsMessage reply) vs
 *               sendConfirmation (awaiting_confirm session + estimate read +
 *               'Estimate ready - ...' reply). The 3-fn adapter surface (D-05)
 *               folds the vague-vs-confirm branch inside finalize; Phase 96 splits
 *               a dedicated refine edge.
 *   - onError:  pick the copy by state.failure presence — generation-failed vs
 *               no-input (byte-identical to the source sendError node).
 *
 * The CORE state (lib/estimate/graph/state.ts) stays strictly channel-neutral.
 * The WhatsApp Send fan-out needs a state SHAPE with the WhatsApp-only fields, so
 * a WhatsApp-superset Annotation (WhatsAppEstimateState) is defined HERE — never
 * in the core.
 *
 * NOTE (replay-safe TTL, HARD-07 — DONE): the SESSION_TTL_MINUTES / expiresAt
 * computation now derives from the durable, server-trusted graph-entry timestamp
 * `state.requestedAt` (set ONCE at the Inngest handler entry), falling back to
 * Date.now() only for direct invokers that omit it. This is replay-safe: when
 * AI-heavy nodes are later promoted to their own step.run via the injected
 * StepRunner (HARD-08), an Inngest retry/replay reuses the same requestedAt, so
 * the TTL does not drift. SESSION_TTL_MINUTES (30) is unchanged.
 */
import { Annotation, StateGraph, Send, START, END } from '@langchain/langgraph'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { getCanonicalBaseUrl } from '@/lib/utils/site-url'
import { buildOwnerEstimateReview } from '@/lib/estimate/owner-review'
import type { WhatsAppMessage } from '@/lib/whatsapp/types'
import {
  MediaTooLargeError,
  classifyInboundMessage,
  isTextBearing,
} from '@/lib/whatsapp/message-policy'
import { requireServiceClient } from '@/lib/supabase/service'
import { getJobPhotoPolicy } from '@/lib/billing/plan-features'
import { findSavedWhatsAppPhoto, reserveWhatsAppPhoto } from '@/lib/whatsapp/job-photo-storage'
import { isAdmittedWhatsAppTrial } from '@/lib/whatsapp/reply-billing'
import {
  buildAskDetailsMessage,
  revertVagueEstimate,
} from '@/lib/whatsapp/ask-details'
import {
  downloadWhatsAppMedia,
  sendWhatsAppMessage,
} from '@/lib/whatsapp/client'
import {
  deriveAudioFormat,
  deriveImageFormat,
  transcribeAudioBuffer,
  analyzeImageBuffer,
} from '@/lib/whatsapp/media'
import { logOutboundMessage } from '@/lib/whatsapp/conversations'
import { sendFirstEstimateTips } from '@/lib/whatsapp/first-estimate-tips'
import { debitWhatsAppMedia, waAttemptId } from '@/lib/whatsapp/credits'
import { getServerStorage } from '@/lib/storage/server'
import { formatMoney } from '@/lib/money/currency'
import {
  numberSections,
  buildNumberedBreakdownLines,
} from '@/lib/whatsapp/estimate-numbering'
import {
  buildConfirmMessage,
  buildDroppedNote,
  buildReviewNote,
} from '@/lib/whatsapp/confirm-message'
import type { EstimateStateType } from '@/lib/estimate/graph/state'
import type { ChannelAdapter } from '@/lib/estimate/graph/types'
import type { EstimateLanguage } from '@/lib/i18n/resolve-estimate-language'
import { failureReasonToChannelCopy } from '@/lib/estimate/failure'
import { formatReviewedRecipient, loadCurrentSession, openEstimateSession, readEstimateReview } from '@/lib/whatsapp/session-commands'

const SESSION_TTL_MINUTES = 30

function sourceId(scope: string): string {
  const id = createHash('sha256').update(scope).digest('hex')
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20, 32)}`
}

// ---------------------------------------------------------------------------
// WhatsApp-superset ingest state (channel-specific — defined HERE, not in core)
//
// The core EstimateState (state.ts) is channel-neutral and carries none of the
// WhatsApp inbound-media fields. The adapter's internal Send fan-out needs a
// state SHAPE with those fields, so define the superset here. currentMessage is
// only populated during the processMessage fan-out via Send; it is optional so
// the base state (without the Send override) remains valid.
// ---------------------------------------------------------------------------

const WhatsAppEstimateState = Annotation.Root({
  companyId: Annotation<string>(),
  projectId: Annotation<string>(),
  ownerPhone: Annotation<string>(),
  messages: Annotation<WhatsAppMessage[]>(),
  currentMessage: Annotation<WhatsAppMessage | undefined>(),
  mediaResults: Annotation<Array<{ msgId: string; ok: boolean; usable?: boolean; reason?: string }>>({
    reducer: (cur, update) => [...cur, ...update],
    default: () => [],
  }),
})

type WhatsAppIngestState = typeof WhatsAppEstimateState.State
export type WhatsAppReplyState = Pick<EstimateStateType, 'companyId' | 'projectId'> &
  Partial<Pick<EstimateStateType, 'estimateId' | 'estimateLanguage' | 'isVague' | 'requestedAt' | 'droppedInputs' | 'failure'>>

/**
 * WhatsApp ChannelAdapter closure-factory (ENGINE-02).
 *
 * companyId / ownerPhone are CLOSURE params (like makeQueryTools), NEVER graph or
 * adapter-input fields — keeping multi-tenant isolation a closure invariant.
 */
export function makeWhatsAppAdapter({
  companyId,
  supabase,
  ownerPhone,
  senderUserId,
  messages = [],
  normalizedMedia,
  recoverSources,
  sendReply,
}: {
  companyId: string
  supabase: SupabaseClient
  ownerPhone: string
  senderUserId?: string | null
  /**
   * Inbound WhatsApp messages for this invocation. Closure-captured (like
   * companyId/ownerPhone) because the channel-neutral core state intentionally
   * does NOT carry WhatsApp fields (D-07) — the WhatsApp wiring supplies them to
   * the factory, not through graph state. Defaults to [] so the closure-factory
   * is also constructible without messages (e.g. the channel-adapter unit test).
   */
  messages?: WhatsAppMessage[]
  normalizedMedia?: { messageId: string; kind: 'audio' | 'photo'; text: string }
  recoverSources?: boolean
  sendReply?: (body: string, revisionEvidence?: string, billable?: boolean) => Promise<string | null>
}) {
  const sendBody = (body: string, revisionEvidence?: string, billable = true) => sendReply
    ? sendReply(body, revisionEvidence, billable)
    : sendWhatsAppMessage(ownerPhone, { type: 'text', text: { body } }, {
      companyId, purpose: billable ? 'bot_reply' : 'ops', billable,
    })
  // -------------------------------------------------------------------------
  // ingest internals — the Send fan-out + per-message processing (relocated
  // verbatim from the supervisor / supervisorEdge / processMessage / gather
  // nodes of lib/whatsapp/estimate-graph.ts).
  // -------------------------------------------------------------------------

  // No-op node. The dynamic fan-out to processMessage happens in supervisorEdge
  // via Send — a LangGraph NODE must return a state update (object) or Command[],
  // NEVER a raw Send[] (that throws InvalidUpdateError). The Send[] belongs on
  // the conditional edge below.
  function supervisorNode(_state: WhatsAppIngestState): Partial<WhatsAppIngestState> {
    return {}
  }

  // Conditional edge for supervisor — map-reduce fan-out. Returns one Send per
  // message (each runs processMessage in parallel) or END when there are none.
  function supervisorEdge(state: WhatsAppIngestState): Send[] | typeof END {
    const msgs = state.messages ?? []
    if (msgs.length === 0) return END
    return msgs.map(
      (msg) => new Send('processMessage', { ...state, currentMessage: msg })
    )
  }

  async function processMessageNode(
    state: WhatsAppIngestState
  ): Promise<Partial<WhatsAppIngestState>> {
    const msg = state.currentMessage
    if (!msg) {
      return { mediaResults: [{ msgId: 'unknown', ok: false, reason: 'no_message' }] }
    }

    const { projectId } = state
    const msgId = msg.id

    try {
      // Same per-type policy as the single-message router (lib/whatsapp/message-policy.ts).
      // Text-bearing decisions (text, interactive/button reply, location, shared contact)
      // become a text recordings row: location → "Job location: ...", contact → "Client: ...".
      const decision = classifyInboundMessage(msg)
      const id = sourceId(`whatsapp:${companyId}:${projectId}:${msgId}`)
      const saveTranscript = async (transcript: string) => {
        const result = await requireServiceClient().from('recordings').insert({
          id, project_id: projectId, company_id: companyId,
          storage_path: null, transcript, duration_seconds: null,
        })
        return !result?.error || result.error.code === '23505'
      }
      if (recoverSources && decision.action === 'process_audio') {
        const { data, error } = await supabase.from('recordings')
          .select('transcript')
          .eq('id', id).eq('company_id', companyId).eq('project_id', projectId).maybeSingle()
        if (error) throw error
        if (data?.transcript?.trim()) {
          return { mediaResults: [{ msgId, ok: true }] }
        }
      }

      if (isTextBearing(decision) && decision.text) {
        const ok = await saveTranscript(decision.text)
        return { mediaResults: [ok ? { msgId, ok } : { msgId, ok, reason: 'text_storage_failed' }] }
      }

      if (decision.action === 'process_audio' && msg.audio?.id) {
        // MIME/codec/extension derivation (codec-param strip + mp4 → m4a remap)
        // is shared with the intent-router path via lib/whatsapp/media.ts.
        const { mimeType, ext } = deriveAudioFormat(msg.audio.mime_type)

        const cachedTranscript = normalizedMedia?.messageId === msgId && normalizedMedia.kind === 'audio'
          ? normalizedMedia.text : undefined
        let audioBuffer: Buffer | null = null
        try {
          audioBuffer = await downloadWhatsAppMedia(msg.audio.id)
        } catch (err) {
          if (!cachedTranscript) {
            const reason = err instanceof MediaTooLargeError ? 'audio_too_large' : 'audio_download_failed'
            return { mediaResults: [{ msgId, ok: false, reason }] }
          }
        }

        // Upload audio to private storage bucket BEFORE transcription so the
        // inbox can play it back even if transcription fails (e.g. missing key).
        const storagePath = `${companyId}/whatsapp/${msgId}.${ext}`
        if (audioBuffer) {
          try {
            await getServerStorage().upload('audio', storagePath, audioBuffer, {
              contentType: mimeType,
              upsert: true,
            })
            const svc = requireServiceClient()
            await svc
              .from('whatsapp_messages')
              .update({ media_url: storagePath })
              .eq('wa_message_id', msgId)
              .eq('company_id', companyId)
          } catch {
            // The stored transcript can still provide scope if audio playback fails.
          }
        }

        let transcript: string
        try {
          // Route transcription through the shared WhatsApp media helper
          // (lib/whatsapp/media.ts), which wraps the channel-neutral ingestion
          // path (UNIFY-01). Same fallback-wrapped primitive underneath; the
          // Send[]/mediaResults batch structure around it is unchanged.
          // ingestMultimodal swallows a single item failure and returns
          // transcripts: [], so transcribeAudioBuffer surfaces '' and the
          // empty-transcript guard below preserves today's ok:false outcome.
          // companyId/projectId attribute the 'audio_minutes' cost row (previously none was recorded).
          // Phase 2a: attemptId = the per-message id, so the debit below (and the intent
          // router's read of the same voice note) share ONE `:debit:audio_minutes` key.
          transcript = cachedTranscript ?? (audioBuffer ? await transcribeAudioBuffer(
            audioBuffer,
            { mimeType, ext },
            { companyId, projectId, attemptId: waAttemptId(msgId) }
          ) : '')
        } catch (err) {
          console.error('[WhatsApp] audio transcription failed:', err)
          return { mediaResults: [{ msgId, ok: false, reason: 'audio_transcription_failed' }] }
        }

        if (!transcript) return { mediaResults: [{ msgId, ok: false, reason: 'empty_transcript' }] }

        // Phase 2a: debit the Whisper spend (never throws; BYOK/metering inside recordCreditDebit).
        await debitWhatsAppMedia({ companyId, wamid: msgId, kind: 'audio' })

        const ok = await saveTranscript(transcript)
        return { mediaResults: [ok ? { msgId, ok } : { msgId, ok, reason: 'audio_storage_failed' }] }
      }

      if (decision.action === 'process_image' && msg.image?.id) {
        const caption = msg.image.caption?.trim()
        const cached = normalizedMedia?.messageId === msgId && normalizedMedia.kind === 'photo'
          ? normalizedMedia.text : undefined
        const photoUnavailable = async (reason: string, useAnalysis = true) => {
          const evidence = (useAnalysis && cached) || caption
          const usable = evidence ? await saveTranscript(evidence) : false
          return { mediaResults: [{ msgId, ok: false, usable, reason }] }
        }
        const svc = requireServiceClient()
        const scope = { id, companyId, projectId }
        const pointInboxAtPhoto = async (storagePath: string) => {
          const { error } = await svc.from('whatsapp_messages').update({ media_url: storagePath })
            .eq('wa_message_id', msgId).eq('company_id', companyId)
          if (error) console.warn('[WhatsApp] photo saved without an inbox attachment')
        }
        const saved = await findSavedWhatsAppPhoto(svc, scope)
        if (saved) {
          await pointInboxAtPhoto(saved.storage_path)
          return { mediaResults: [saved.ai_description?.trim()
            ? { msgId, ok: true }
            : { msgId, ok: false, reason: 'photo_empty_analysis' }] }
        }

        const policy = await getJobPhotoPolicy(companyId, isAdmittedWhatsAppTrial(companyId)).catch(() => null)
        if (!policy) return await photoUnavailable('photo_storage_failed', false)
        if (!policy.allowed || policy.storageBytes === 0) return await photoUnavailable('photo_plan_required', false)

        let imageBuffer: Buffer
        try {
          imageBuffer = await downloadWhatsAppMedia(msg.image.id)
        } catch (err) {
          if (err instanceof MediaTooLargeError) {
            return await photoUnavailable('photo_too_large')
          }
          console.error('[WhatsApp] image download failed:', err)
          return await photoUnavailable('photo_download_failed')
        }

        let reservation: Awaited<ReturnType<typeof reserveWhatsAppPhoto>>
        try {
          reservation = await reserveWhatsAppPhoto(svc, scope, imageBuffer, policy)
        } catch {
          return await photoUnavailable('photo_storage_failed')
        }
        if (reservation.reason) return await photoUnavailable(reservation.reason)

        // Vision still receives the source bytes and MIME type. Only the
        // normalized private WebP is retained in object storage.
        const { mimeType } = deriveImageFormat(msg.image.mime_type)
        const aiDescription = cached === undefined
          ? await analyzeImageBuffer(imageBuffer, mimeType, {
            companyId, projectId, attemptId: waAttemptId(msgId),
          })
          : caption && (cached === caption || cached.startsWith(`${caption}\n\n`))
            ? cached.slice(caption.length).trim() : cached
        // Phase 2a: debit the vision spend as 'photo_batch' (per-message key, never throws).
        if (aiDescription) await debitWhatsAppMedia({ companyId, wamid: msgId, kind: 'photo' })

        const photo = {
          id,
          project_id: projectId,
          company_id: companyId,
          storage_path: reservation.storagePath,
          storage_bytes: reservation.bytes,
          trial_capture: reservation.trial,
          ai_description: aiDescription || null,
          caption: msg.image.caption ?? null,
          sort_order: 0,
        }
        const result = await svc.from('photos').insert(photo)
        // A concurrent retry can finish the same reservation first. Confirm
        // the scoped row before publishing its path or releasing that lease.
        const persisted = result.error ? await findSavedWhatsAppPhoto(svc, scope) : photo
        if (!persisted) {
          // An ambiguous write can still commit. Leave the reservation and
          // object for recovery or the orphan sweep instead of deleting them.
          return await photoUnavailable('photo_storage_failed')
        }
        if (persisted.storage_path === reservation.storagePath) {
          await svc.from('job_photo_upload_reservations').delete()
            .eq('photo_id', id).eq('company_id', companyId).eq('storage_path', reservation.storagePath)
        }
        await pointInboxAtPhoto(persisted.storage_path)
        if (!persisted.ai_description?.trim()) {
          return await photoUnavailable('photo_empty_analysis')
        }
        return { mediaResults: [{ msgId, ok: true }] }
      }

      // Stickers/reactions: nothing to ingest and NOT usable input (no row, no reply).
      if (decision.action === 'ignore') return { mediaResults: [] }
      // Video / documents / unknown types are never processed. The handler already
      // answered the owner once (localized) before dispatch; here they just count as dropped.
      return { mediaResults: [{ msgId, ok: false, reason: `unsupported_${decision.reason}` }] }
    } catch (err) {
      // T-mq2-01: never re-throw — return ok:false so parallel branches continue
      console.error('[WhatsApp] processMessage unexpected error:', err)
      return {
        mediaResults: [
          { msgId, ok: false, reason: err instanceof Error ? err.message : 'unknown_error' },
        ],
      }
    }
  }

  // Convergence point — no-op (mirrors the source gather node).
  function gatherNode(_state: WhatsAppIngestState): Partial<WhatsAppIngestState> {
    return {}
  }

  // Internal WhatsApp media-ingestion graph: supervisor → Send[] fan-out →
  // processMessage[] (parallel) → gather. Compiled once and reused per ingest.
  const ingestGraph = new StateGraph(WhatsAppEstimateState)
    .addNode('supervisor', supervisorNode)
    .addNode('processMessage', processMessageNode)
    .addNode('gather', gatherNode)
    .addEdge(START, 'supervisor')
    .addConditionalEdges('supervisor', supervisorEdge, ['processMessage', END])
    .addEdge('processMessage', 'gather')
    .addEdge('gather', END)
    .compile()

  // -------------------------------------------------------------------------
  // The ChannelAdapter surface (D-05): ingest / finalize / onError.
  // -------------------------------------------------------------------------

  return {
    channel: 'whatsapp',

    /**
     * Turn raw WhatsApp inbound messages into persisted recordings/photos via the
     * internal Send fan-out, then enforce the has-usable-input precondition. NEVER
     * throws — a no-usable-input outcome becomes a `failure?` state channel so the
     * core routes to onError (preserving the source checkInputsEdge → sendError
     * semantics). The WhatsApp messages/ownerPhone are read from the (WhatsApp-
     * superset) initial state the WhatsApp wiring supplies.
     */
    async ingest(state: EstimateStateType): Promise<Partial<EstimateStateType>> {
      const result = await ingestGraph.invoke({
        companyId,
        projectId: state.projectId,
        ownerPhone,
        // Inbound messages come from the closure (the WhatsApp wiring supplies
        // them to the factory) — the channel-neutral core state does not carry
        // them. Fall back to any messages threaded through the (superset) initial
        // state for invokers that pass them through state instead.
        messages: messages.length
          ? messages
          : (state as unknown as WhatsAppIngestState).messages ?? [],
        currentMessage: undefined,
        mediaResults: [],
      })

      // HARD-05: summarize the items that failed ingestion into a NEUTRAL
      // count + reason-code summary (no channel token) so finalize can report
      // partial success. The mediaResults array itself lives only in this
      // WhatsApp-superset ingest sub-graph and is dropped after ingest returns.
      const failed = (result.mediaResults ?? []).filter((r) => !r.ok)
      const droppedInputs = failed.length
        ? { count: failed.length, reasons: failed.map((r) => r.reason ?? 'unknown_error') }
        : undefined

      const hasUsableInput = (result.mediaResults ?? []).some((r) => r.ok || r.usable)
      if (!hasUsableInput) {
        // No usable input — signal failure-as-state so the core's checkInputs
        // edge routes to the adapter's onError terminal (no-input reply copy).
        // Total failure is owned by onError; do NOT also attach droppedInputs —
        // the per-item note is for partial success only.
        return { failure: { reason: 'no_usable_input' } }
      }
      // Partial success: carry the neutral summary forward so finalize can note
      // the dropped item(s) in the single reply. Omit it on full success.
      return droppedInputs ? { droppedInputs } : {}
    },

    /**
     * Deliver the result on WhatsApp. Branch on state.isVague (D-05, 3-fn
     * surface): vague → askDetails (revert the $0 estimate + awaiting_details
     * session + buildAskDetailsMessage reply); otherwise → sendConfirmation
     * (awaiting_confirm session + estimate read + 'Estimate ready - ...' reply).
     */
    async finalize(state: WhatsAppReplyState): Promise<Partial<EstimateStateType>> {
      const { projectId, estimateId, estimateLanguage } = state

      // estimateLanguage is guaranteed present at this node (set by generate) but
      // we narrow defensively with a fallback to 'en'. Resolved ONCE here so both
      // the localized dropped-item note and the confirmation frame share it.
      const language = (estimateLanguage ?? 'en') as EstimateLanguage

      // HARD-05: one aggregated dropped-item note for a partial-success batch,
      // localized (pt/en/es). Composed INTO the single existing reply in both
      // branches below — never a second sendWhatsAppMessage call (never-reply
      // invariant). Empty when nothing was dropped (full success).
      const droppedNote = buildDroppedNote(language, state.droppedInputs)
      // Use the durable graph request time for expiry and out-of-order replacement.
      const requestedAtMs = state.requestedAt ?? Date.now()
      const sessionWindow = {
        requestedAt: new Date(requestedAtMs).toISOString(),
        expiresAt: new Date(requestedAtMs + SESSION_TTL_MINUTES * 60_000).toISOString(),
      }

      if (state.isVague) {
        // --- askDetails (vague) ------------------------------------------------
        // Remove the $0 estimate and revert the project to draft so the next
        // inbound message regenerates cleanly against the same project.
        await revertVagueEstimate(supabase, projectId, estimateId ?? null, companyId)

        const opened = await openEstimateSession(supabase, {
          companyId, ownerPhone, senderUserId, projectId,
          state: 'awaiting_details',
          estimateId: null,
          ...sessionWindow,
        })
        if (!opened) return {}

        const askBody = buildAskDetailsMessage(language)
        const body = droppedNote ? `${askBody}\n\n${droppedNote}` : askBody
        const wamid = await sendBody(body)
        if (sendReply && !wamid) return {}
        await logOutboundMessage(requireServiceClient(), {
          companyId,
          contactPhone: ownerPhone,
          body,
          msgType: 'text',
          waMessageId: wamid,
          status: 'sent',
        }).catch(() => undefined)

        return {}
      }

      // --- sendConfirmation (usable estimate) ----------------------------------
      if (!estimateId) throw new Error('Cannot open a WhatsApp confirmation without an estimate')
      // Embed items so the confirmation shows a STABLE numbered breakdown
      // (sections 1..N, items N.M). Those numbers are what the owner references
      // in edit commands ("change item 2.3 to 85") — resolved by the same
      // sort_order-based numbering (lib/whatsapp/estimate-numbering.ts). No
      // `.order()` is chained; numberSections sorts in JS (ordering invariant).
      const { data: estimate, error } = await supabase
        .from('estimates')
        .select(
          'total, currency_code, summary, updated_at, ai_meta, sections:estimate_sections(id, title, subtotal, sort_order, items:estimate_items(id, description, quantity, unit, unit_price, total, sort_order, confidence))'
        )
        .eq('id', estimateId)
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .single()
      if (error || !estimate) throw new Error('Could not read the WhatsApp confirmation estimate', { cause: error })
      const review = senderUserId === undefined ? null : await readEstimateReview(supabase, companyId, projectId, estimateId)
      if (review && review.revision !== estimate.updated_at) {
        throw new Error('The estimate changed while preparing its WhatsApp confirmation')
      }

      const totalNum = (estimate as { total: number } | null)?.total ?? 0
      const currencyCode =
        (estimate as { currency_code: string | null } | null)?.currency_code ?? 'USD'
      const total = formatMoney(totalNum, currencyCode)
      const sectionRows =
        (estimate as { sections?: Parameters<typeof numberSections>[0] } | null)?.sections ?? []
      const numberedSections = numberSections(sectionRows)
      const breakdown = buildNumberedBreakdownLines(numberedSections, currencyCode)

      // Localized (pt/en/es) confirmation frame around the language-neutral
      // numbered breakdown. The literal *send*/*cancel* protocol tokens and the
      // N.M edit-command example numbers are preserved across all languages;
      // buildConfirmMessage owns the frame strings (lib/whatsapp/confirm-message.ts).
      const body = buildConfirmMessage(language, {
        total, breakdown, droppedNote,
        reviewNote: buildReviewNote(language, buildOwnerEstimateReview(estimate)),
        recipientNote: review ? formatReviewedRecipient(review, language) : undefined,
        estimateUrl: `${getCanonicalBaseUrl()}/projects/${projectId}?tab=estimate&estimate=${estimateId}`,
      })

      const opened = await openEstimateSession(supabase, {
        companyId, ownerPhone, senderUserId, projectId,
        state: 'awaiting_confirm',
        estimateId,
        ...sessionWindow,
      })
      if (!opened) return {}

      const wamid = await sendBody(body, review ? JSON.stringify(review) : undefined)
      if (sendReply && !wamid) return {}
      if (review && wamid) {
        const session = await loadCurrentSession(supabase, companyId, ownerPhone)
        if (session?.draft_project_id === projectId && session.draft_estimate_id === estimateId && !session.review_generation) {
          const { error: bindError } = await supabase.rpc('whatsapp_bind_estimate_review', {
            p_company_id: companyId, p_phone_number: ownerPhone, p_sender_user_id: senderUserId,
            p_session_id: session.id, p_estimate_id: estimateId, p_review: review, p_expected_generation: null,
          })
          if (bindError) throw new Error('Could not bind the delivered estimate review', { cause: bindError })
        }
      }
      await logOutboundMessage(requireServiceClient(), {
        companyId,
        contactPhone: ownerPhone,
        body,
        msgType: 'text',
        waMessageId: wamid,
        status: 'sent',
      }).catch(() => undefined)

      // Phase 3b: after the company's FIRST ready estimate on WhatsApp, two short tips
      // (once, atomically claimed). We are inside the 24h window: the owner just acted.
      // Best-effort and never throws, so the confirmation above is never affected.
      await sendFirstEstimateTips(requireServiceClient(), companyId, ownerPhone, language)

      return {}
    },

    /**
     * Terminal failure side-effect (the source sendError node). Reached from two
     * paths and picks the copy by state.failure presence (byte-identical copies):
     *   1. no usable input  → ingest set failure { reason: 'no_usable_input' }
     *   2. generation threw → generate set failure { reason: 'generation_failed' }
     * This is the LAST line of defense guaranteeing the owner always gets SOME
     * reply, turning the previously-silent failure into a visible, recoverable one.
     */
    async onError(state: Pick<WhatsAppReplyState, 'failure'>): Promise<Partial<EstimateStateType>> {
      // Source the reply copy from the single failure map (HARD-04). The exact
      // strings for generation_failed/no_usable_input are preserved verbatim there
      // (regression-gated). Falls back to the no-input copy when failure is unset.
      const body = failureReasonToChannelCopy(state.failure?.reason ?? 'no_usable_input')
      const wamid = await sendBody(body, undefined, false)
      if (sendReply && !wamid) return {}
      await logOutboundMessage(requireServiceClient(), {
        companyId,
        contactPhone: ownerPhone,
        body,
        msgType: 'text',
        waMessageId: wamid,
        status: 'sent',
      }).catch(() => undefined)
      return {}
    },
  } satisfies ChannelAdapter
}
