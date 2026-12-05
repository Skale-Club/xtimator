/**
 * Phase 67: Inngest function — wraps Whisper transcription with step.run checkpoints.
 * Replaces the inline Whisper fetch currently in lib/actions/recording.ts:transcribeRecording.
 *
 * Implements:
 *   - INNGEST-03 (Whisper moves out of synchronous server action)
 *   - INNGEST-06 (idempotent dispatch via a deterministic event id minted at
 *     every call site — `transcribe-${recordingId}`, or `-r${dispatchNonce}`
 *     suffixed on a genuine Retry. The function-level `idempotency` config
 *     that used to key on `event.data.recordingId` was REMOVED in 260707-lyq:
 *     it additionally absorbed genuine user Retries for 24h — see the comment
 *     on the createFunction config below.)
 *
 * Phase 167 (BILL-02/04/05/06) additions:
 *   - The Whisper step reads `recordings.transcript` FIRST, BEFORE the storage
 *     download, and SHORT-CIRCUITS (no download, no Whisper call, no cost row,
 *     no debit) when a transcript already exists — a Retry after a LATER
 *     pipeline-stage failure (e.g. generate) must never re-pay Whisper
 *     (v4.19 audit D3).
 *   - When NOT short-circuited, the duration used for cost/debit/entitlement is
 *     the SERVER-DERIVED `deriveAudioMinutes` value (byte-clamp, one-sided) —
 *     never the raw client-declared `duration_seconds` (audit D2's "declare 1s
 *     on a 10-min blob" exploit).
 *   - The plan's per-estimate `maxAudioMinutesPerEstimate` entitlement is
 *     enforced against that derived value BEFORE the Whisper call, throwing a
 *     NonRetriableError on rejection (deterministic — retrying burns 2 more
 *     attempts for nothing) so onFailure fires immediately with zero spend.
 *   - `transcribeAudioOR` now returns `{ text, servedBy }`; the job attributes
 *     BOTH the pipeline event and the cost row to the provider that actually
 *     served the call (always 'openrouter') instead
 *     of hardcoding 'openrouter' (audit D5).
 */
import { NonRetriableError } from 'inngest'
import { randomUUID } from 'node:crypto'
import { inngest } from '@/lib/inngest/client'
import { assertCompanyWritable } from '@/lib/demo/guard'
import { requireServiceClient } from '@/lib/supabase/service'
import { serverStorage } from '@/lib/storage/server'
import { transcribeAudioOR } from '@/lib/ai/openrouter-client'
import { transcriberFormatFromPath } from '@/lib/ai/audio-format'
import { getTranscriptionModel } from '@/lib/platform-config'
import { notify } from '@/lib/notifications/dispatch'
import { buildNotificationCopy } from '@/lib/notifications/copy'
import { recordPipelineEvent } from '@/lib/observability/pipeline-events'
import { notifyOps } from '@/lib/observability/ops-alert'
import { recordCreditDebit } from '@/lib/billing/credit-ledger'
import { authorizeTrialPhotoEstimate } from '@/lib/billing/trial-photo-estimates'
import { deriveAudioMinutes } from '@/lib/billing/whisper-cost'
import { getEntitlementsForTier } from '@/lib/entitlements-server'
import {
  EVENT_TRANSCRIBE_AUDIO,
  EVENT_ESTIMATE_GENERATE,
  type TranscribeAudioPayload,
} from '@/lib/inngest/events'

async function loadCompanyForRecording(recordingId: string): Promise<{
  companyId: string | null
  userId: string | null
  projectId: string | null
  durationSeconds: number | null
  /** Phase 167 (BILL-05): loaded up-front so the short-circuit decision runs BEFORE the storage download. */
  transcript: string | null
  /** Phase 167 (BILL-06): needed to resolve the per-estimate audio-minute entitlement cap. */
  tier: string | null
}> {
  try {
    const svc = requireServiceClient()
    const { data } = await svc
      .from('recordings')
      .select('company_id, project_id, duration_seconds, transcript, companies(user_id, tier)')
      .eq('id', recordingId)
      .single()
    const row = data as {
      company_id?: string | null
      project_id?: string | null
      duration_seconds?: number | null
      transcript?: string | null
      companies?: { user_id?: string | null; tier?: string | null } | null
    } | null
    return {
      companyId: row?.company_id ?? null,
      userId: row?.companies?.user_id ?? null,
      projectId: row?.project_id ?? null,
      durationSeconds: row?.duration_seconds ?? null,
      transcript: row?.transcript ?? null,
      tier: row?.companies?.tier ?? null,
    }
  } catch {
    return {
      companyId: null,
      userId: null,
      projectId: null,
      durationSeconds: null,
      transcript: null,
      tier: null,
    }
  }
}

export const transcribeAudioJob = inngest.createFunction(
  {
    id: 'transcribe-audio',
    // 260707-lyq (P4): the function-level `idempotency` config (previously
    // keyed on the recordingId event field) has been REMOVED. Event-id dedup
    // (deterministic ids at every dispatch site) already guarantees
    // at-most-once per dispatch intent; function-level idempotency
    // additionally absorbed genuine Retries for 24h (260707-lyq audit) —
    // removed so a nonce'd retry can actually run.
    concurrency: { limit: 1, key: 'event.data.recordingId' },
    retries: 2,
    triggers: [{ event: EVENT_TRANSCRIBE_AUDIO }],
    // Phase 77 NOTIF-04: ai_job.failed on retry exhaustion. Phase 167 (BILL-06):
    // this ALSO fires immediately (no wasted retries) when the whisper-transcribe
    // step throws a NonRetriableError for an over-cap recording.
    onFailure: async ({ event, error }) => {
      const payload = (event as { data?: { event?: { data?: TranscribeAudioPayload } } })
        .data?.event?.data
      if (!payload) return
      const { companyId, userId, projectId } = await loadCompanyForRecording(payload.recordingId)
      const denied = await assertCompanyWritable(companyId)
      if (denied) return
      const eventDenied = await assertCompanyWritable(payload.companyId)
      if (eventDenied) return

      // Phase 92 (EVENT-02/D-05): terminal failed transcribe event via onFailure.
      await recordPipelineEvent({
        attemptId: payload.attemptId ?? randomUUID(),
        requestId: payload.requestId,
        inputType: payload.inputType ?? 'recording',
        step: 'transcribe',
        status: 'failed',
        companyId,
        projectId,
        userId,
        provider: 'openrouter',
        errorMessage: String(error),
      })

      // quick-260705-c1y-03: additive ops alert BEFORE the !companyId early return
      // so a company-less transcription failure is still surfaced to ops. Never-throw
      // fire-and-forget; does not gate or alter the tenant notify() below.
      void notifyOps({
        kind: 'transcription_failed',
        title: 'Audio transcription failed after retries',
        message: `recording=${payload.recordingId} company=${companyId ?? 'unknown'} err=${error instanceof Error ? error.message : String(error)}`,
        severity: 'error',
        dedupeKey: `transcribe_fail:${payload.recordingId}`,
        suppressWindowSec: 600,
      })

      if (!companyId) return
      const ctx = {
        jobType: 'Audio transcription',
        errorMessage: error instanceof Error ? error.message : String(error),
      }
      const copy = buildNotificationCopy('ai_job.failed', ctx)
      void notify({
        companyId,
        userId,
        eventType: 'ai_job.failed',
        title: copy.title,
        body: copy.body,
        copyContext: ctx,
        resourceType: 'recording',
        resourceId: payload.recordingId,
        metadata: { dedupe_key: `ai-fail-transcribe-${payload.recordingId}` },
      })
    },
  },
  async ({ event, step }) => {
    const data = event.data as TranscribeAudioPayload
    const { recordingId, storagePath } = data
    const inputType = data.inputType ?? 'recording'

    // Phase 92 (EVENT-02/D-03): started event at handler entry (best-effort).
    // Phase 167 (BILL-05): also carries the transcript up-front so the
    // short-circuit decision below never needs a second DB round-trip.
    const ident = await loadCompanyForRecording(recordingId)
    const denied = await assertCompanyWritable(ident.companyId)
    if (denied) return { skipped: true, reason: 'demo_readonly' as const }
    const eventDenied = await assertCompanyWritable(data.companyId)
    if (eventDenied) return { skipped: true, reason: 'demo_readonly' as const }
    // Phase 92 (EVENT-02/D-08): attempt lineage with server fallback. The id,
    // t0 and the `started` event live in ONE memoized step (same fix as
    // generate-estimate's 'generation-start'): Inngest replays the handler from
    // the top at every step boundary, so a bare `?? randomUUID()` minted a new id
    // per replay (breaking the audio_minutes cost read-back keyed on it), a bare
    // Date.now() measured only the last leg, and `void recordPipelineEvent`
    // re-fired a duplicate `started` row each time. Awaited, not voided, so the
    // write is not cut off when the step returns (recordPipelineEvent never throws).
    const { attemptId, t0 } = await step.run('transcribe-start', async () => {
      const id = data.attemptId ?? randomUUID()
      await recordPipelineEvent({
        attemptId: id,
        requestId: data.requestId,
        inputType,
        step: 'transcribe',
        status: 'started',
        companyId: ident.companyId,
        projectId: ident.projectId,
        userId: ident.userId,
      })
      return { attemptId: id, t0: Date.now() }
    })

    if (data.autoGenerateEstimate && ident.projectId && ident.companyId) {
      const projectId = ident.projectId
      const companyId = ident.companyId
      await step.run('authorize-trial-photo-estimate', () =>
        authorizeTrialPhotoEstimate({ companyId, projectId, attemptId })
      )
    }

    // Platform-wide speech-to-text model (super-admin selectable, DB-driven, no
    // redeploy). Falls back to whisper-1 when unset. Resolved once and threaded
    // into BOTH the transcription call and the cost attribution so the recorded
    // model always matches what actually ran.
    const sttModel = await getTranscriptionModel()

    // Step 1: short-circuit (BILL-05) + entitlement-gated (BILL-06) Whisper call.
    // A failure inside a LATER step never re-runs this one on the SAME run
    // (Inngest step memoization); a genuine cross-run Retry is what the
    // transcript-exists short-circuit below protects against.
    const transcription = await step.run('whisper-transcribe', async () => {
      // BILL-05: read recordings.transcript FIRST — BEFORE the storage
      // download — so a Retry dispatched after a LATER pipeline stage
      // (e.g. generate) failed never re-downloads the audio OR re-calls
      // Whisper when this recording was already transcribed.
      if (ident.transcript && ident.transcript.trim().length > 0) {
        return {
          transcript: ident.transcript,
          servedBy: null as 'primary' | null,
          shortCircuited: true as const,
          derivedMinutes: null as number | null,
        }
      }

      const supabase = requireServiceClient()
      // Phase 188 (PROV-01/PROV-02): serverStorage() honors the
      // server-wide provider selection instead of a hardcoded raw
      // supabase.storage.from(...) call — this call site predates
      // Phase 188 and was missed by Plans 01-03 (a genuine STORAGE-03
      // escape hatch found by Plan 04's census gate).
      let fileData: Blob
      try {
        fileData = await serverStorage(supabase).download('audio', storagePath)
      } catch (dlErr) {
        throw new Error(
          `Failed to download audio: ${dlErr instanceof Error ? dlErr.message : 'no data'}`
        )
      }

      // iPhone recordings are stored as .mp4; the transcriber needs m4a for them.
      const ext = transcriberFormatFromPath(storagePath)

      // BILL-02: server-derived duration from the downloaded blob's real size
      // (byte-clamp, one-sided) — the "declare 1s on a 10-min blob" exploit no
      // longer produces a near-zero cost/debit, because the derivation only
      // ever corrects an UNDER-declaration, never an honest/over-declaration.
      const derived = deriveAudioMinutes({
        declaredSeconds: ident.durationSeconds,
        blobBytes: fileData.size,
      })
      if (
        derived.source === 'byte_clamp' &&
        ident.durationSeconds != null &&
        derived.minutes - ident.durationSeconds / 60 > 1
      ) {
        // Structured log: the exploit signature (declared far below the
        // byte-derived floor, >1 minute discrepancy). Never blocks — the
        // corrected value is already what cost/debit/entitlement use below.
        console.warn('[transcribe-audio] byte-clamp correction (possible under-declaration)', {
          recordingId,
          declaredSeconds: ident.durationSeconds,
          derivedMinutes: derived.minutes,
        })
      }

      // BILL-06: enforce the plan's per-estimate audio-minute entitlement
      // against the DERIVED (server-truth) duration, BEFORE the Whisper call.
      // Previously this entitlement (free 2 / pro 15 / business 30 min) was
      // enforced NOWHERE (audit D2/dead-entitlement finding). A rejection here
      // throws NonRetriableError — the violation is deterministic, so retrying
      // would just fail the same way 2 more times before onFailure ever fires.
      const tier = ident.tier ?? 'free'
      const entitlements = await getEntitlementsForTier(tier)
      if (derived.minutes > entitlements.maxAudioMinutesPerEstimate) {
        throw new NonRetriableError(
          `This recording (${derived.minutes.toFixed(1)} min) exceeds the ${tier} plan's ${entitlements.maxAudioMinutesPerEstimate}-minute per-estimate audio limit.`
        )
      }

      // BILL-05/D5: transcribeAudioOR now surfaces which provider actually
      // served the call — no more hardcoding 'openrouter' downstream.
      // Phase 3 (3.4): costContext makes transcribeAudioOR record the REAL
      // provider cost itself under THIS attemptId (operation 'audio_minutes'),
      // so the job no longer writes its own minutes x rate estimate and the
      // debit step below reads the real row back.
      const { text, servedBy } = await transcribeAudioOR(fileData, ext, sttModel, {
        attemptId,
        companyId: ident.companyId,
        projectId: ident.projectId,
      })
      return {
        transcript: text,
        servedBy,
        shortCircuited: false as const,
        derivedMinutes: derived.minutes,
      }
    })

    // Step 2: Save transcript (+ the corrected duration when byte-clamp
    // fired, so downstream UI/quota views show the truth) — separate step so
    // a DB error doesn't re-call Whisper. Skipped entirely on short-circuit:
    // the DB already holds this transcript, nothing changed.
    if (!transcription.shortCircuited) {
      await step.run('save-transcript', async () => {
        const supabase = requireServiceClient()
        const update: { transcript: string; duration_seconds?: number } = {
          transcript: transcription.transcript,
        }
        if (transcription.derivedMinutes != null) {
          update.duration_seconds = Math.round(transcription.derivedMinutes * 60)
        }
        const { error } = await supabase
          .from('recordings')
          .update(update)
          .eq('id', recordingId)
        if (error) throw new Error(`Failed to save transcript: ${error.message}`)
      })
    }

    // Phase 3 (3.4): credit debit for the transcription runs BEFORE the chained
    // generate dispatch, so a dispatch that exhausts its retries can never leave
    // the audio spend un-debited. Skipped on a short-circuited retry (the
    // original run already paid and debited) and when the tenant is unknown.
    // The cost row is the REAL one transcribeAudioOR recorded under this
    // attemptId (costContext above); the read-back is scoped to 'audio_minutes'
    // because the attemptId is shared with photos/generate of the same capture.
    // Bounded read-back (3 x 150ms) covers a not-yet-committed row; an absent
    // or all-null row stays null (recordCreditDebit then no-ops: never guess 0).
    if (!transcription.shortCircuited && ident.companyId) {
      const debitCompanyId = ident.companyId
      await step.run('record-credit-debit', async () => {
        const svc = requireServiceClient()
        let realCostUsd: number | null = null
        for (let i = 0; i < 3; i++) {
          const { data } = await svc
            .from('ai_cost_events')
            .select('real_cost_usd')
            .eq('attempt_id', attemptId)
            .eq('operation_type', 'audio_minutes')
          const rows = (data ?? []) as { real_cost_usd: number | null }[]
          if (rows.length > 0) {
            const known = rows
              .map((r) => r.real_cost_usd)
              .filter((c): c is number => c != null)
            realCostUsd = known.length > 0 ? known.reduce((a, b) => a + b, 0) : null
            break
          }
          await new Promise((r) => setTimeout(r, 150))
        }
        await recordCreditDebit({
          companyId: debitCompanyId,
          operationType: 'audio_minutes',
          realCostUsd,
          attemptId,
        })
      })
    }

    // When the client requested fire-and-forget mode, chain directly into
    // estimate generation so the user can navigate away immediately after
    // uploading the recording. ident.projectId is already loaded above. This
    // dispatch is UNCONDITIONAL on shortCircuited — a short-circuited retry
    // still needs the generate stage to (re-)run, which is exactly the case
    // this short-circuit exists to serve cheaply.
    if (data.autoGenerateEstimate && ident.projectId) {
      await step.run('dispatch-generate-estimate', async () => {
        // Credit recalibration 2026-11-19: NO credit re-check here. The capture
        // was gated once at its entry (the whole estimate's gate), and this
        // step's own analysis was already charged: skipping the generation now
        // would leave the customer charged with no estimate. A shortfall goes to
        // credit_debt, and the next capture is refused at its entry.
        const reqId = data.requestId ?? randomUUID()
        await inngest.send({
          name: EVENT_ESTIMATE_GENERATE,
          id: `estimate-${ident.projectId}-${reqId}`,
          data: {
            companyId: data.companyId,
            projectId: ident.projectId!,
            requestId: reqId,
            language: data.estimateLanguage,
            // 260821 (billing double-debit fix): forward the RESOLVED attemptId
            // (the one this job's own audio_minutes cost row was written under and debited by)
            // — not the possibly-undefined data.attemptId, which would break
            // attemptId lineage into the chained generate event whenever the
            // producer omitted it.
            attemptId,
            inputType: 'recording' as const,
            channel: 'web' as const,
            // 260928: who gets the "estimate ready" push.
            notifyUserId: data.notifyUserId,
          },
        })
      })
    }

    // Phase 167 (BILL-05/D5): the provider that actually served THIS run.
    // null (no fresh call happened) when short-circuited.
    const provider: 'openrouter' | null = transcription.shortCircuited ? null : 'openrouter'

    // Phase 92 (EVENT-02/D-03): terminal succeeded event with duration_ms.
    await recordPipelineEvent({
      attemptId,
      requestId: data.requestId,
      inputType,
      step: 'transcribe',
      status: 'succeeded',
      companyId: ident.companyId,
      projectId: ident.projectId,
      userId: ident.userId,
      provider,
      durationMs: Date.now() - t0,
    })

    // Phase 77 NOTIF-04: opt-in success notification.
    try {
      const { companyId, userId } = await loadCompanyForRecording(recordingId)
      if (companyId) {
        const ctx = {
          jobType: 'Audio transcription',
        }
        const copy = buildNotificationCopy('ai_job.completed', ctx)
        void notify({
          companyId,
          userId,
          eventType: 'ai_job.completed',
          title: copy.title,
          body: copy.body,
          copyContext: ctx,
          resourceType: 'recording',
          resourceId: recordingId,
          metadata: { dedupe_key: `ai-ok-transcribe-${recordingId}` },
        })
      }
    } catch {
      /* best-effort */
    }

    return { transcript: transcription.transcript }
  }
)
