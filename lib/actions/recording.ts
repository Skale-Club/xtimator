'use server'

import { randomUUID } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'
import { requireServiceClient } from '@/lib/supabase/service'
import { serverStorage } from '@/lib/storage/server'
import { isOwnedStoragePath } from '@/lib/storage/owned-path'
import { revalidatePath } from 'next/cache'
import { getIntegrationKey } from '@/lib/platform-config'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { recordPipelineEvent } from '@/lib/observability/pipeline-events'
import { assertWritable } from '@/lib/demo/guard'
import { recordJobOwnership } from '@/lib/inngest/job-ownership'
import { checkCredits } from '@/lib/billing/credit-ledger'
import { getEstimatedCredits } from '@/lib/billing/estimated-credits'
import {
  creditBlockState,
  billingCreateDenied,
  BILLING_BLOCK_MESSAGES,
} from '@/lib/billing/access-guard'
import type { BillingBlockCode } from '@/lib/billing/block-codes'
import { getEntitlementsForTier } from '@/lib/entitlements-server'
import { rateLimit } from '@/lib/ratelimit'
import { deterministicUuid } from '@/lib/ids/deterministic-uuid'

// 260707-lyq (P4): Billing v2 credit gate shared by every server-owned dispatch
// path in this module (startRecordingPipeline, createTextRecording's optional
// chain). SEED-055 Phase D: the denial carries `code` ('paywalled' |
// 'out_of_credits') plus the matching BILLING_BLOCK_MESSAGES copy.

// The credit gate fails CLOSED: when the balance cannot be read, no AI work is
// dispatched and the caller gets a retryable message (never a silent free run).
const CREDIT_GATE_UNAVAILABLE_MESSAGE = "We couldn't start this right now. Please try again."
const TOO_MANY_ATTEMPTS_MESSAGE = 'Too many attempts. Try again in a minute.'
const TOO_MANY_ATTEMPTS_LATER_MESSAGE = 'Too many attempts. Please try again later.'

/**
 * Same per-user limits the API routes apply to paid AI work, so the server
 * actions are not a way around them. `kind: 'transcribe'` mirrors
 * app/api/transcribe/route.ts (transcribePerMinute); `kind: 'estimate'`
 * mirrors app/api/generate-estimate/route.ts (userEstimatePerHour + Day).
 * Identifier is the signed-in user id (claims.sub), like the routes; falls
 * back to the company id only when the claim carries no subject. Returns the
 * message to show, or null when allowed. Fails open without Redis (rateLimit).
 */
async function aiDispatchLimited(
  kind: 'transcribe' | 'estimate',
  userId: string | undefined,
  companyId: string,
): Promise<string | null> {
  const key = userId ?? companyId
  if (kind === 'transcribe') {
    const rl = await rateLimit('transcribePerMinute', key)
    return rl.allowed ? null : TOO_MANY_ATTEMPTS_MESSAGE
  }
  const hourly = await rateLimit('userEstimatePerHour', key)
  if (!hourly.allowed) return TOO_MANY_ATTEMPTS_LATER_MESSAGE
  const daily = await rateLimit('userEstimatePerDay', key)
  if (!daily.allowed) return TOO_MANY_ATTEMPTS_LATER_MESSAGE
  return null
}

/**
 * The estimate's entry credit gate, FAIL CLOSED: checkCredits is asked to
 * report an unreadable balance as `unavailable` (instead of failing open) and
 * that is turned into a throw here, so every caller's catch refuses the
 * dispatch with CREDIT_GATE_UNAVAILABLE_MESSAGE.
 */
async function estimateCreditGateAllows(
  supabase: Parameters<typeof checkCredits>[0],
  companyId: string,
): Promise<boolean> {
  const credit = await checkCredits(supabase, companyId, await getEstimatedCredits('estimate'), {
    failClosed: true,
  })
  if (credit.unavailable) throw new Error('credit gate unavailable')
  return credit.allowed
}

async function getAuthContext() {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' as const }

  const activeCompanyId = await getActiveCompanyId()
  if (!activeCompanyId) return { error: 'No company found' as const }

  // getActiveCompanyId() already validated membership (company_members FK →
  // companies), so the company row provably exists — skip a redundant SELECT.
  const company = { id: activeCompanyId }

  const denied = await assertWritable()
  if (denied) return denied

  // 260928: the caller's id, carried on generation events so the "estimate
  // ready" push reaches the person who started the capture.
  return { supabase, company, userId: typeof claims.sub === 'string' ? claims.sub : undefined }
}

type RecordingClient = Awaited<ReturnType<typeof createClient>>

async function captureProjectExists(supabase: RecordingClient, projectId: string, companyId: string) {
  const { data } = await supabase.from('projects').select('id').eq('id', projectId).eq('company_id', companyId).maybeSingle()
  return !!data
}

/** A repeated capture submission keeps its first saved source and activity. */
async function saveRecordingRow(supabase: RecordingClient, row: {
  company_id: string
  project_id: string
  storage_path: string | null
  duration_seconds: number
  transcript?: string
}, id?: string) {
  if (!id) {
    const { data, error } = await supabase.from('recordings').insert(row).select().single()
    return { data, error, inserted: !!data }
  }

  const saved = await supabase.from('recordings')
    .upsert({ ...row, id }, { onConflict: 'id', ignoreDuplicates: true })
    .select()
    .maybeSingle()
  if (saved.data || saved.error) return { ...saved, inserted: !!saved.data }

  const existing = await supabase.from('recordings').select()
    .eq('id', id).eq('company_id', row.company_id).eq('project_id', row.project_id).single()
  return { ...existing, inserted: false }
}

function captureRecordingId(kind: 'audio' | 'scope', companyId: string, projectId: string, captureId: string) {
  return deterministicUuid(`capture-recording:${JSON.stringify([kind, companyId, projectId, captureId])}`)
}

// Text-only recording — no audio file, transcript is the typed description
export async function createTextRecording(
  projectId: string,
  description: string,
  attemptId?: string,
  options?: {
    autoGenerateEstimate?: boolean
    requestId?: string
    estimateLanguage?: 'en' | 'pt' | 'es'
  }
) {
  // Phase 92 (EVENT-02/D-08): server fallback so an event is never dropped.
  const eventAttemptId = attemptId ?? randomUUID()
  const requestId = options?.autoGenerateEstimate ? options.requestId ?? randomUUID() : options?.requestId
  const t0 = Date.now()
  const ctx = await getAuthContext()
  if ('error' in ctx) {
    // 260707-grq: auth early-return was previously invisible in /admin/events.
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'manual_text',
      step: 'save_recording',
      status: 'failed',
      companyId: null,
      projectId,
      errorMessage: ctx.error,
      errorCode: 'auth',
      durationMs: Date.now() - t0,
      provider: null,
    })
    return { error: ctx.error }
  }
  const { supabase, company } = ctx
  if (requestId && !(await captureProjectExists(supabase, projectId, company.id))) {
    return { error: 'Project not found' }
  }

  // SEED-055 Phase D: creating anything is gated even when the description is
  // only being saved (no auto-generate) - a paywalled company is read-only and
  // an out-of-credits one cannot start new work.
  const billingDenied = await billingCreateDenied(company.id, 'estimate')
  if (billingDenied) {
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'manual_text',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId,
      errorCode: 'insufficient_credits',
      errorMessage: 'Insufficient credits',
      provider: null,
    })
    return { error: billingDenied.error, code: billingDenied.code }
  }

  const { data: recording, error: insertError, inserted } = await saveRecordingRow(supabase, {
      project_id: projectId,
      company_id: company.id,
      storage_path: null, // text-only: no audio file
      transcript: description,
      duration_seconds: 0,
    }, requestId && captureRecordingId('scope', company.id, projectId, eventAttemptId))

  if (insertError || !recording) {
    // Phase 92 (EVENT-02): terminal failed save_recording event (best-effort).
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'manual_text',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId,
      errorMessage: 'Failed to save description',
      durationMs: Date.now() - t0,
      provider: null,
    })
    return { error: 'Failed to save description. Please try again.' }
  }

  // Log activity (skip status update — text-only has no audio to track)
  if (inserted) {
    await supabase.from('estimate_activity').insert({
      project_id: projectId,
      company_id: company.id,
      event_type: 'description_added',
      metadata: { source: 'text_input' },
    })
  }

  // Phase 92 (EVENT-02): single terminal succeeded save_recording event (D-03
  // collapse — synchronous step, no started row). Additive; never blocks return.
  const savedEvent = recordPipelineEvent({
    attemptId: eventAttemptId,
    requestId,
    inputType: 'manual_text',
    step: 'save_recording',
    status: 'succeeded',
    companyId: company.id,
    projectId,
    estimateId: null,
    durationMs: Date.now() - t0,
    provider: null,
  })
  if (requestId) await savedEvent

  revalidatePath(`/projects/${projectId}`)

  // 260707-hhp (P1): optional server-side chain into generate-estimate — closes
  // the client gap between saving a typed description and dispatching generation.
  // Lazy-imported + try/caught in the same style as transcribeRecording's dispatch.
  if (options?.autoGenerateEstimate && requestId) {
    // Same per-user limits as POST /api/generate-estimate (this branch
    // dispatches the same paid generation). The description is already saved.
    const limited = await aiDispatchLimited('estimate', ctx.userId, company.id)
    if (limited) {
      void recordPipelineEvent({
        attemptId: eventAttemptId,
        inputType: 'manual_text',
        step: 'generate_estimate',
        status: 'failed',
        companyId: company.id,
        projectId,
        errorCode: 'rate_limited',
        errorMessage: 'Rate limit exceeded',
        provider: null,
      })
      return { error: limited }
    }

    // 260707-lyq (P4): Billing v2 credit gate — insufficient credits BLOCK the
    // generate-estimate dispatch (plain saves stay free: this whole branch only
    // runs when autoGenerateEstimate was requested). The gate fails CLOSED: if
    // checkCredits itself errors, nothing is dispatched and the caller can retry.
    let creditsAllowed = true
    try {
      creditsAllowed = await estimateCreditGateAllows(supabase, company.id)
    } catch (err) {
      console.warn('[createTextRecording] checkCredits failed — failing closed:', err)
      void recordPipelineEvent({
        attemptId: eventAttemptId,
        inputType: 'manual_text',
        step: 'generate_estimate',
        status: 'failed',
        companyId: company.id,
        projectId,
        errorCode: 'credit_check_failed',
        errorMessage: 'Credit check unavailable',
        provider: null,
      })
      return { error: CREDIT_GATE_UNAVAILABLE_MESSAGE }
    }
    if (!creditsAllowed) {
      void recordPipelineEvent({
        attemptId: eventAttemptId,
        inputType: 'manual_text',
        step: 'save_recording',
        status: 'failed',
        companyId: company.id,
        projectId,
        errorCode: 'insufficient_credits',
        errorMessage: 'Insufficient credits',
        provider: null,
      })
      // SEED-055 Phase D: machine code so the UI can pick Subscribe vs Buy credits.
      const code = await creditBlockState(company.id, 'estimate')
      return { error: BILLING_BLOCK_MESSAGES[code], code }
    }

    const { inngest } = await import('@/lib/inngest/client')
    const { EVENT_ESTIMATE_GENERATE } = await import('@/lib/inngest/events')
    try {
      const { ids } = await inngest.send({
        name: EVENT_ESTIMATE_GENERATE,
        id: `estimate-${projectId}-${requestId}`,
        data: {
          companyId: company.id,
          projectId,
          requestId,
          language: options.estimateLanguage,
          attemptId: eventAttemptId,
          inputType: 'manual_text' as const,
          channel: 'web' as const,
          notifyUserId: ctx.userId,
        },
      })
      if (ids[0]) await recordJobOwnership(ids[0], company.id)
      return { data: recording, jobId: ids[0] }
    } catch (err) {
      void recordPipelineEvent({
        attemptId: eventAttemptId,
        inputType: 'manual_text',
        step: 'generate_estimate',
        status: 'failed',
        companyId: company.id,
        projectId,
        errorMessage: String(err instanceof Error ? err.message : err).slice(0, 300),
        errorCode: 'dispatch_failed',
        provider: null,
      })
      return { error: 'Your description was saved but generation could not start — please retry.' }
    }
  }

  return { data: recording }
}

// Pre-launch audit fix (A-2 / B10): storagePath and durationSeconds are
// client-declared. Two abuse vectors this closes:
//   1. A storagePath outside the caller's own company prefix would let the
//      transcribe worker (service role, no ownership check on the download
//      itself) read another tenant's audio file if that path were ever
//      guessed/leaked.
//   2. duration_seconds feeds computeWhisperCostUsd (lib/inngest/functions/
//      transcribe-audio.ts) — a declared 0 makes that return null, which is a
//      no-op for the credit debit ("free" transcription). Reject non-positive
//      and unreasonably large values outright rather than trusting the client.
// NOTE: this validates the CLAIMED duration against a sane range — it does
// not (yet) probe the actual audio file to derive a ground-truth duration,
// which would need an audio-parsing dependency this codebase doesn't carry
// today. Tracked as a follow-up if the range check proves insufficient.
// Absolute sanity ceiling for a declared duration (1h). The real per-estimate cap is the
// tier's maxAudioMinutesPerEstimate (free 2 / pro 15 / business 30), enforced below.
const MAX_RECORDING_DURATION_SECONDS_ABSOLUTE = 60 * 60

export async function createRecording(
  projectId: string,
  storagePath: string,
  durationSeconds: number,
  attemptId?: string
) {
  return createRecordingInternal(projectId, storagePath, durationSeconds, attemptId)
}

async function createRecordingInternal(
  projectId: string,
  storagePath: string,
  durationSeconds: number,
  attemptId: string | undefined,
  requestId?: string,
) {
  // Phase 92 (EVENT-02/D-08): server fallback so an event is never dropped.
  const eventAttemptId = attemptId ?? randomUUID()
  const t0 = Date.now()
  const ctx = await getAuthContext()
  if ('error' in ctx) {
    // 260707-grq: auth early-return was previously invisible in /admin/events.
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: null,
      projectId,
      errorMessage: ctx.error,
      errorCode: 'auth',
      durationMs: Date.now() - t0,
      provider: null,
    })
    return { error: ctx.error }
  }
  const { supabase, company } = ctx

  if (!isOwnedStoragePath(storagePath, company.id)) {
    // 260707-grq: cross-tenant / malformed path — was previously invisible.
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId,
      errorMessage: 'Invalid recording path.',
      errorCode: 'validation_path',
      durationMs: Date.now() - t0,
      provider: null,
    })
    return { error: 'Invalid recording path.' }
  }
  if (!(durationSeconds > 0) || durationSeconds > MAX_RECORDING_DURATION_SECONDS_ABSOLUTE) {
    // 260707-grq (TODAY'S PRODUCTION KILLER): a stale client duration=0 hits this
    // branch — now visible in /admin/events instead of silently killing the pipeline.
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId,
      errorMessage: `Invalid recording duration: ${durationSeconds}s (client sent a non-positive or oversized value)`,
      errorCode: 'validation_duration',
      durationMs: Date.now() - t0,
      provider: null,
    })
    return { error: 'Invalid recording duration.' }
  }

  // BILL-06 (167-01) — synchronous-UX belt: cheap pre-dispatch rejection when
  // the CLIENT-DECLARED duration already exceeds this company's per-estimate
  // audio-minute entitlement (free 2 / pro 15 / business 30 by default, read
  // live from billing_config — never hardcoded here). This is NOT the
  // authoritative gate: a dishonest under-declaration sails straight through
  // this check and is caught server-side by the byte-clamp-derived check
  // inside the transcribe Inngest job (lib/inngest/functions/transcribe-audio.ts,
  // deriveAudioMinutes). This check exists only so an HONEST over-long
  // recording fails fast with a clear message instead of silently dispatching
  // a doomed transcription job.
  const { data: companyTierRow } = await supabase
    .from('companies')
    .select('tier')
    .eq('id', company.id)
    .single()
  const tier = (companyTierRow as { tier?: string } | null)?.tier ?? 'free'
  const entitlements = await getEntitlementsForTier(tier)
  if (durationSeconds / 60 > entitlements.maxAudioMinutesPerEstimate) {
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId,
      errorMessage: `Recording (${(durationSeconds / 60).toFixed(1)} min) exceeds the ${tier} plan's ${entitlements.maxAudioMinutesPerEstimate}-minute per-estimate audio limit.`,
      errorCode: 'audio_minutes_exceeded',
      durationMs: Date.now() - t0,
      provider: null,
    })
    return {
      error: `This recording is too long for your ${tier} plan (max ${entitlements.maxAudioMinutesPerEstimate} min per estimate). Trim it or upgrade to continue.`,
    }
  }

  const { data: recording, error: insertError, inserted } = await saveRecordingRow(supabase, {
      project_id: projectId,
      company_id: company.id,
      storage_path: storagePath,
      duration_seconds: durationSeconds,
    }, requestId && captureRecordingId('audio', company.id, projectId, eventAttemptId))

  if (insertError || !recording) {
    // Phase 92 (EVENT-02): terminal failed save_recording event (best-effort).
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId,
      errorMessage: 'Failed to create recording',
      durationMs: Date.now() - t0,
      provider: null,
    })
    return { error: 'Failed to create recording. Please try again.' }
  }

  // Check if first recording for project — update status to 'recording' per D-20
  if (inserted) {
    const { count } = await supabase
      .from('recordings')
      .select('*', { count: 'exact', head: true })
      .eq('project_id', projectId)

    if (count === 1) {
      await supabase.from('projects').update({ status: 'recording' }).eq('id', projectId)
    }

    await supabase.from('estimate_activity').insert({
      project_id: projectId,
      company_id: company.id,
      event_type: 'recording_added',
      metadata: { duration_seconds: durationSeconds },
    })
  }

  // Phase 92 (EVENT-02): single terminal succeeded save_recording event (D-03
  // collapse — synchronous step, no started row). This is an ADDITIONAL insert
  // into pipeline_events — the recording_added write above stays untouched (D-10).
  const savedEvent = recordPipelineEvent({
    attemptId: eventAttemptId,
    requestId,
    inputType: 'recording',
    step: 'save_recording',
    status: 'succeeded',
    companyId: company.id,
    projectId,
    estimateId: null,
    durationMs: Date.now() - t0,
    provider: null,
  })
  if (requestId) await savedEvent

  revalidatePath(`/projects/${projectId}`)
  return { data: recording }
}

/**
 * Phase 67 refactor: dispatches Whisper work to Inngest instead of awaiting inline.
 *
 * Auth/ownership semantics are preserved (RLS via authenticated supabase client).
 * Return shape CHANGED: was `{ data: { transcript } }`, now `{ data: { jobId } }`.
 * Callers should poll `GET /api/jobs/{jobId}` to discover completion. The
 * canonical dispatch surface is the NEW `POST /api/transcribe` route; this
 * server action is kept as a thin wrapper for backwards compatibility with
 * the existing `components/capture/capture-recorder.tsx`
 * call sites (Plan 67-05 will rewire those to the route + polling hook).
 *
 * Implements: INNGEST-03.
 */
export async function transcribeRecording(
  recordingId: string,
  attemptId?: string,
  options?: {
    autoGenerateEstimate?: boolean
    requestId?: string
    estimateLanguage?: 'en' | 'pt' | 'es'
    /**
     * 260707-lyq (P4): retry ordinal. When set (Retry), folded into the
     * dispatched event id as `-r${dispatchNonce}` so the re-dispatch gets a
     * genuinely NEW Inngest event id instead of colliding with the original
     * dispatch's `transcribe-${recordingId}` id.
     */
    dispatchNonce?: number
  }
) {
  return transcribeRecordingInternal(recordingId, attemptId, options, true)
}

/**
 * Shared body of transcribeRecording. `enforceLimits` is false only for
 * startRecordingPipeline, which applies the same limits once up front (before
 * it creates a recording row) so one capture is never counted twice. It is a
 * module-private argument: the exported server action always enforces.
 */
async function transcribeRecordingInternal(
  recordingId: string,
  attemptId: string | undefined,
  options:
    | {
        autoGenerateEstimate?: boolean
        requestId?: string
        estimateLanguage?: 'en' | 'pt' | 'es'
        dispatchNonce?: number
        projectId?: string
        typedScope?: string
      }
    | undefined,
  enforceLimits: boolean
) {
  // 260707-grq: no attemptId fallback previously existed here — mint one so
  // every early-return below has a stable id to write a pipeline event against.
  const eventAttemptId = attemptId ?? randomUUID()

  const ctx = await getAuthContext()
  if ('error' in ctx) {
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'transcribe',
      status: 'failed',
      companyId: null,
      projectId: null,
      errorMessage: ctx.error,
      errorCode: 'auth',
      provider: null,
    })
    return { error: ctx.error }
  }
  const { supabase } = ctx

  if (enforceLimits) {
    // Same limits as POST /api/transcribe (Whisper) and, for a capture that
    // ends in an estimate, POST /api/generate-estimate (once per capture: a
    // Retry carries dispatchNonce and is not counted against it again).
    const limited =
      (await aiDispatchLimited('transcribe', ctx.userId, ctx.company.id)) ??
      (options?.autoGenerateEstimate && !options.dispatchNonce
        ? await aiDispatchLimited('estimate', ctx.userId, ctx.company.id)
        : null)
    if (limited) {
      void recordPipelineEvent({
        attemptId: eventAttemptId,
        inputType: 'recording',
        step: 'transcribe',
        status: 'failed',
        companyId: ctx.company.id,
        projectId: null,
        errorCode: 'rate_limited',
        errorMessage: 'Rate limit exceeded',
        provider: null,
      })
      return { error: limited }
    }
  }

  // Get recording row (RLS-enforced via authenticated client)
  const { data: recording } = await supabase
    .from('recordings')
    .select('storage_path, company_id, project_id')
    .eq('id', recordingId)
    .single()

  if (!recording || recording.company_id !== ctx.company.id ||
    (options?.projectId && recording.project_id !== options.projectId)) {
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'transcribe',
      status: 'failed',
      companyId: null,
      projectId: null,
      errorMessage: 'Recording not found',
      errorCode: 'not_found',
      provider: null,
    })
    return { error: 'Recording not found' }
  }
  if (!recording.storage_path) {
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'transcribe',
      status: 'failed',
      companyId: recording.company_id as string,
      projectId: recording.project_id as string,
      errorMessage: 'This recording has no audio file to transcribe.',
      errorCode: 'no_audio',
      provider: null,
    })
    return { error: 'This recording has no audio file to transcribe.' }
  }

  if (enforceLimits && options?.autoGenerateEstimate && !options.dispatchNonce) {
    // Credit recalibration 2026-11-19: a capture that ends in an estimate is
    // gated ONCE, here, on the whole estimate's entry gate; once accepted, the
    // chained steps (transcription, photos, generation) always finish. A Retry
    // (dispatchNonce) of an accepted capture is not gated again.
    const denied = await billingCreateDenied(recording.company_id as string, 'estimate')
    if (denied) return { error: denied.error, code: denied.code }
  }

  const projectId = recording.project_id as string
  if (options?.typedScope) {
    // Generation already reads the project's saved transcript rows. Save the
    // scope separately so the audio row can still be transcribed or reused.
    const scope = await saveRecordingRow(supabase, {
      project_id: projectId,
      company_id: ctx.company.id,
      storage_path: null,
      duration_seconds: 0,
      transcript: options.typedScope,
    }, captureRecordingId('scope', ctx.company.id, projectId, recordingId))
    if (scope.error || !scope.data) return { error: 'Failed to save description. Please try again.' }
  }

  // Dispatch via Inngest. Importing inngest client + events here is safe —
  // server actions already run server-side. Lazy-imported to keep this module
  // pure at the top level (matches the existing import-on-demand style used
  // elsewhere in the codebase for cross-layer deps).
  const { inngest } = await import('@/lib/inngest/client')
  const { EVENT_TRANSCRIBE_AUDIO } = await import('@/lib/inngest/events')

  // 260707-grq: previously an inngest.send throw propagated as an unhandled
  // server-action 500 that the client's runPipeline does NOT catch — the UI
  // hung on 'transcribing' forever. Now degrades to a friendly retryable error.
  try {
    // Capture retries use the dispatch ID. Standalone transcription callers
    // keep their existing recording and optional nonce event IDs.
    const eventId = options?.projectId && options.requestId
      ? `transcribe-${recordingId}-${options.requestId}`
      : `transcribe-${recordingId}${options?.dispatchNonce ? `-r${options.dispatchNonce}` : ''}`
    if (options?.projectId && options.requestId) {
      await recordPipelineEvent({
        attemptId: eventAttemptId,
        requestId: options.requestId,
        inputType: 'recording',
        step: 'transcribe',
        status: 'started',
        companyId: ctx.company.id,
        projectId,
      })
    }
    const { ids } = await inngest.send({
      name: EVENT_TRANSCRIBE_AUDIO,
      id: eventId,
      data: {
        companyId: recording.company_id as string,
        recordingId,
        storagePath: recording.storage_path as string,
        attemptId: eventAttemptId,
        notifyUserId: ctx.userId,
        ...(options?.dispatchNonce !== undefined && { dispatchNonce: options.dispatchNonce }),
        ...(options?.autoGenerateEstimate && {
          autoGenerateEstimate: true,
          requestId: options.requestId,
          estimateLanguage: options.estimateLanguage,
        }),
      },
    })
    // Awaited — see app/api/transcribe/route.ts for why this must not race the
    // client's first poll.
    if (ids[0]) await recordJobOwnership(ids[0], recording.company_id as string)

    return { data: { jobId: ids[0] } }
  } catch (err) {
    void recordPipelineEvent({
      attemptId: eventAttemptId,
      inputType: 'recording',
      step: 'transcribe',
      status: 'failed',
      companyId: recording.company_id as string,
      projectId: recording.project_id as string,
      errorMessage: String(err instanceof Error ? err.message : err).slice(0, 300),
      errorCode: 'dispatch_failed',
      provider: null,
    })
    return { error: 'Transcription service is temporarily unavailable — your recording is saved. Please retry.' }
  }
}

/**
 * Save the capture sources and enqueue one transcribe-to-generate chain after
 * audio upload. Repeating the request keeps the saved rows and the event ID.
 * An explicitly failed run can be retried with a new request ID and the same
 * attempt ID and recording ID.
 */
export async function startRecordingPipeline(input: {
  projectId: string
  storagePath?: string       // required when recordingId is absent
  durationSeconds?: number   // required when recordingId is absent
  recordingId?: string       // Retry: reuse the existing row
  attemptId: string
  requestId: string
  typedScope?: string
  estimateLanguage?: 'en' | 'pt' | 'es'
  dispatchNonce?: number     // Retry ordinal for transcription telemetry
}): Promise<
  { data: { recordingId: string; transcribeJobId: string } } | { error: string; code?: BillingBlockCode; recordingId?: string }
> {
  // 260707-lyq (P4): Billing v2 credit gate — insufficient credits BLOCK this
  // entire server-owned dispatch path, before a recording is created OR a
  // transcription is (re-)dispatched. Mirrors app/api/analyze-photos/route.ts's
  // checkCredits call (same client type and insufficient-result shape; the
  // op's estimate now comes from billing_config.estimatedCreditsByOp).
  const ctx = await getAuthContext()
  // Reconstructed (not forwarded as-is): same TS quirk noted below at
  // createRecording's error-widening call site — getAuthContext's inferred
  // return type widens `error` to `string | undefined` once narrowed here
  // against this function's explicit `{ error: string }` return annotation.
  // The nullish fallback is unreachable at runtime (every branch always
  // assigns a real message).
  if ('error' in ctx) return { error: ctx.error ?? 'Not authenticated' }
  const { supabase, company } = ctx
  if (!(await captureProjectExists(supabase, input.projectId, company.id))) return { error: 'Project not found' }
  if (input.storagePath && !input.storagePath.startsWith(`${company.id}/${input.projectId}/`)) {
    return { error: 'Invalid recording path.' }
  }

  // Same limits as the API routes, applied ONCE for this capture, before any
  // recording row is created (the dispatch below skips them: no double count).
  const transcribeLimited = await aiDispatchLimited('transcribe', ctx.userId, company.id)
  let recordingId = input.recordingId
  if (!transcribeLimited && !recordingId && input.storagePath) {
    // An interrupted response can omit the ID of an already accepted audio
    // row. Look it up using the same capture identity that saved it after the
    // fresh credit gate, and require the exact uploaded source.
    const { data, error } = await supabase.from('recordings').select('id')
      .eq('id', captureRecordingId('audio', company.id, input.projectId, input.attemptId))
      .eq('company_id', company.id)
      .eq('project_id', input.projectId)
      .eq('storage_path', input.storagePath)
      .maybeSingle()
    if (error) return { error: "We couldn't check this recording right now. Please try again." }
    recordingId = data?.id
  }
  // Estimate limits and entry credits apply to new recordings only.
  const limited = transcribeLimited ?? (!recordingId ? await aiDispatchLimited('estimate', ctx.userId, company.id) : null)
  if (limited) {
    void recordPipelineEvent({
      attemptId: input.attemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId: input.projectId,
      errorCode: 'rate_limited',
      errorMessage: 'Rate limit exceeded',
      provider: null,
    })
    return { error: limited }
  }

  let creditsAllowed = true
  try {
    // Credit recalibration 2026-11-19: this pipeline always ends in an estimate,
    // so it is gated on the whole estimate's entry gate, once. A Retry of an
    // accepted capture (recordingId present) is not gated again: its audio may
    // already be charged, and refusing now would leave it with no estimate.
    if (!recordingId) {
      creditsAllowed = await estimateCreditGateAllows(supabase, company.id)
    }
  } catch (err) {
    // Fail CLOSED — when the balance cannot be read, dispatch nothing; the
    // capture can simply be retried (the audio stays on the device).
    console.warn('[startRecordingPipeline] checkCredits failed — failing closed:', err)
    void recordPipelineEvent({
      attemptId: input.attemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId: input.projectId,
      errorCode: 'credit_check_failed',
      errorMessage: 'Credit check unavailable',
      provider: null,
    })
    return { error: CREDIT_GATE_UNAVAILABLE_MESSAGE }
  }
  if (!creditsAllowed) {
    void recordPipelineEvent({
      attemptId: input.attemptId,
      inputType: 'recording',
      step: 'save_recording',
      status: 'failed',
      companyId: company.id,
      projectId: input.projectId,
      errorCode: 'insufficient_credits',
      errorMessage: 'Insufficient credits',
      provider: null,
    })
    // The gate above is the estimate's, so the wall is too (it read 'audio_minutes',
    // which a 3-credit balance passes - a Pro subscriber then saw "Subscribe").
    const code = await creditBlockState(company.id, 'estimate')
    return { error: BILLING_BLOCK_MESSAGES[code], code }
  }

  if (!recordingId) {
    if (!input.storagePath || !input.durationSeconds) {
      return { error: 'Missing recording data.' }
    }
    const created = await createRecordingInternal(
      input.projectId,
      input.storagePath,
      input.durationSeconds,
      input.attemptId,
      input.requestId,
    )
    // Reconstructed (not forwarded as-is): TS widens the multi-branch inferred
    // return type of createRecording's sibling error strings to include
    // `undefined`; the nullish fallback below is unreachable at runtime (every
    // branch always assigns a real message) and keeps this call site's return
    // type a clean `{ error: string }`.
    if ('error' in created) {
      return { error: created.error ?? 'Failed to create recording. Please try again.' }
    }
    recordingId = created.data.id as string
  }

  const dispatched = await transcribeRecordingInternal(
    recordingId,
    input.attemptId,
    {
      autoGenerateEstimate: true,
      requestId: input.requestId,
      estimateLanguage: input.estimateLanguage,
      dispatchNonce: input.dispatchNonce,
      projectId: input.projectId,
      typedScope: typeof input.typedScope === 'string' ? input.typedScope.trim() : undefined,
    },
    false,
  )
  if ('error' in dispatched) {
    return { recordingId, error: dispatched.error ?? 'Transcription service is temporarily unavailable — your recording is saved. Please retry.' }
  }

  return { data: { recordingId, transcribeJobId: dispatched.data.jobId } }
}

// 260707-grq: client-leg telemetry. The capture pipeline is orchestrated by the browser;
// when a step fails CLIENT-side (or a server action's error return is only visible in the
// browser), this authed, best-effort action lands a failed row in pipeline_events so the
// attempt is visible in /admin/events. Never throws; message truncated; enum-validated
// against the pipeline_events CHECK constraints.
const REPORTABLE_STEPS = ['save_recording', 'transcribe', 'analyze', 'generate_estimate'] as const
const REPORTABLE_INPUT_TYPES = ['recording', 'photo', 'manual_text'] as const

export async function reportClientPipelineFailure(input: {
  attemptId: string
  projectId: string
  step: (typeof REPORTABLE_STEPS)[number]
  inputType: (typeof REPORTABLE_INPUT_TYPES)[number]
  errorMessage: string
}) {
  try {
    const ctx = await getAuthContext()
    if ('error' in ctx) return { error: ctx.error }
    if (!REPORTABLE_STEPS.includes(input.step)) return { error: 'Invalid step' }
    if (!REPORTABLE_INPUT_TYPES.includes(input.inputType)) return { error: 'Invalid input type' }
    void recordPipelineEvent({
      attemptId: input.attemptId,
      inputType: input.inputType,
      step: input.step,
      status: 'failed',
      companyId: ctx.company.id,
      projectId: input.projectId,
      errorMessage: String(input.errorMessage ?? '').slice(0, 300),
      errorCode: 'client_reported',
      provider: null,
    })
    return { data: true }
  } catch {
    return { error: 'report failed' }
  }
}

export async function updateTranscript(recordingId: string, transcript: string) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase } = ctx

  const { error } = await supabase
    .from('recordings')
    .update({ transcript })
    .eq('id', recordingId)

  if (error) return { error: 'Failed to update transcript' }

  return { data: true }
}

export async function deleteRecording(recordingId: string) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase } = ctx

  // Get recording to find storage_path and project_id
  const { data: recording } = await supabase
    .from('recordings')
    .select('storage_path, project_id')
    .eq('id', recordingId)
    .single()

  if (!recording) return { error: 'Recording not found' }

  // Delete from Storage audio bucket (skip for text-only recordings with no audio file)
  // Phase 188 (PROV-01): serverStorage() honors the server-wide provider
  // selection. In Supabase mode this is byte-identical to the prior Supabase-only factory call
  // — same user-scoped client, same storage.objects RLS. In R2 mode the client
  // is ignored and that RLS layer does not exist, so getAuthContext()'s
  // assertWritable() + getActiveCompanyId() company-membership check above is
  // the sole authorization gate for this object.
  if (recording.storage_path) {
    try {
      await serverStorage(supabase).delete('audio', recording.storage_path)
    } catch {
      return { error: 'Failed to delete audio file' }
    }
  }

  // Delete DB row
  const { error: dbError } = await supabase
    .from('recordings')
    .delete()
    .eq('id', recordingId)

  if (dbError) return { error: 'Failed to delete recording' }

  revalidatePath(`/projects/${recording.project_id}`)
  return { data: true }
}
