/**
 * Phase 67: Inngest function — wraps Phase 41 generateEstimateForProject service
 * with step.run checkpoints. Retries skip already-successful steps so Anthropic
 * is never charged twice for the same job.
 *
 * Implements:
 *   - INNGEST-02 (route returns jobId; recordUsage on success only)
 *   - INNGEST-06 (idempotent via event.data.requestId)
 */
import { continueOrPauseForCredits, type StepLike } from '@/lib/inngest/credit-pause'
import { authorizeTrialPhotoEstimate, releaseTrialPhotoEstimate } from '@/lib/billing/trial-photo-estimates'
import { randomUUID } from 'node:crypto'
import { inngest } from '@/lib/inngest/client'
import { queueFirstEstimateConversion } from '@/lib/marketing/conversions/queue'
import { assertCompanyWritable } from '@/lib/demo/guard'
import { makeDefaultAdapter } from '@/lib/estimate/adapters/default'
import { buildEstimateGraph } from '@/lib/estimate/graph'
import { persistPatchedEstimate } from '@/lib/services/persist-patched-estimate'
import { requireServiceClient } from '@/lib/supabase/service'
import { recordUsage, notifyQuotaThresholds } from '@/lib/quota'
import { getEntitlementsForTier } from '@/lib/entitlements-server'
import { recordCreditDebit } from '@/lib/billing/credit-ledger'
import { chargeableGenerationCostUsd } from '@/lib/billing/markup-ops'
import { notify } from '@/lib/notifications/dispatch'
import { buildNotificationCopy } from '@/lib/notifications/copy'
import { recordPipelineEvent } from '@/lib/observability/pipeline-events'
import { runWithPipelineRequest } from '@/lib/observability/pipeline-request'
import {
  POST_PERSIST_FAILURE,
  readPersistedCaptureResult,
  writePersistedCaptureResult,
  type CaptureResultScope,
  type PersistedCaptureResult,
} from '@/lib/estimate/attempt-journal'
import { notifyOps } from '@/lib/observability/ops-alert'
import { sendEstimatePush } from '@/lib/notifications/estimate-push'
import {
  EVENT_ESTIMATE_GENERATE,
  type EstimateGeneratePayload,
} from '@/lib/inngest/events'
import { CallbackHandler } from '@langfuse/langchain'
import { langfuseProcessor } from '@/instrumentation'

async function loadOwnerUserId(companyId: string): Promise<string | null> {
  try {
    const svc = requireServiceClient()
    const { data } = await svc
      .from('companies')
      .select('user_id')
      .eq('id', companyId)
      .single()
    return (data as { user_id?: string | null } | null)?.user_id ?? null
  } catch {
    return null
  }
}

/**
 * onFailure helper: the attempt id the run ACTUALLY used. When the producer sent
 * `attemptId` it is authoritative. Otherwise the memoized `generation-start` step
 * minted a random id and wrote the `generate_estimate/started` pipeline_events row
 * for this project; read the newest such row (runs are serialized per project by
 * the concurrency key) at or after the triggering event's timestamp. A fresh random
 * id is the last resort only (lookup failed / no row), never the first choice.
 */
export async function resolveFailureAttemptId(
  payload: Pick<EstimateGeneratePayload, 'attemptId' | 'companyId' | 'projectId'>,
  eventTsMs?: number,
): Promise<string> {
  if (payload.attemptId) return payload.attemptId
  try {
    const svc = requireServiceClient()
    let q = svc
      .from('pipeline_events')
      .select('attempt_id')
      .eq('company_id', payload.companyId)
      .eq('project_id', payload.projectId)
      .eq('step', 'generate_estimate')
      .eq('status', 'started')
    if (typeof eventTsMs === 'number' && Number.isFinite(eventTsMs)) {
      q = q.gte('created_at', new Date(eventTsMs).toISOString())
    }
    const { data } = await q.order('created_at', { ascending: false }).limit(1)
    const found = (data as { attempt_id?: string | null }[] | null)?.[0]?.attempt_id
    if (found) return found
  } catch {
    // fall through to the last-resort random id
  }
  return randomUUID()
}

async function findPersistedResult(payload: EstimateGeneratePayload, attemptId: string) {
  try {
    const svc = requireServiceClient()
    const { data } = await svc.from('pipeline_events').select('estimate_id')
      .eq('company_id', payload.companyId)
      .eq('project_id', payload.projectId)
      .eq('attempt_id', attemptId)
      .eq('step', 'generate_estimate')
      .eq('metadata->>requestId', payload.requestId)
      .eq('metadata->>persistedResult', 'true')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    return data as { estimate_id: string | null } | null
  } catch {
    return null
  }
}

const RESULT_WRITE_ERROR = 'AggregateError'
const RESULT_WRITE_BRAND = 'xtimator-finalized-capture-result-v1'

function confirmedGraphResult(error: unknown, scope: CaptureResultScope): (PersistedCaptureResult & { errorMessage: string }) | undefined {
  if (!error || typeof error !== 'object') return
  const { name, message, cause } = error as { name?: unknown; message?: unknown; cause?: { name?: unknown; message?: unknown } | null }
  if (name !== RESULT_WRITE_ERROR || cause?.name !== 'RangeError' || cause.message !== RESULT_WRITE_BRAND || typeof message !== 'string') return
  try {
    const { attemptId, requestId, companyId, projectId, estimateId, photosSkipped, errorMessage } = JSON.parse(message)
    if (attemptId === scope.attemptId && requestId === scope.requestId && companyId === scope.companyId && projectId === scope.projectId &&
      (estimateId === null || (typeof estimateId === 'string' && estimateId))) {
      return {
        estimateId, errorMessage: typeof errorMessage === 'string' ? errorMessage : 'Post-generation work failed.',
        ...(typeof photosSkipped === 'number' && photosSkipped > 0 ? { photosSkipped } : {}),
      }
    }
  } catch {
    // A malformed failure carried no result descriptor.
  }
}

export const generateEstimateJob = inngest.createFunction(
  {
    id: 'generate-estimate',
    idempotency: 'event.data.companyId + "-" + event.data.projectId + "-" + event.data.requestId',
    retries: 2,
    // Pre-launch audit fix (M-2): serialize generation runs PER PROJECT. The
    // idempotency key above (company + project + requestId) only dedupes the SAME request (a retry of one
    // attempt) — it does nothing for two genuinely different attempts fired
    // close together (a double-click, or two channels racing: web + chat/MCP,
    // each minting its own requestId). The version-bump/is_current flip inside
    // generateEstimateForProject is read-then-write, so two concurrent runs
    // against the same project could both read the same max(version) and both
    // write is_current=true. limit:1 per projectId forces the second run to
    // queue behind the first rather than race it.
    concurrency: {
      limit: 1,
      key: 'event.data.projectId',
    },
    triggers: [{ event: EVENT_ESTIMATE_GENERATE }],
    // Phase 77 NOTIF-04: on final retry exhaustion fire ai_job.failed.
    onFailure: async ({ event, error }) => {
      const failure = (event as { data?: { event?: { data?: EstimateGeneratePayload; ts?: number }; error?: unknown } }).data
      const original = failure?.event
      const payload = original?.data
      if (!payload) return
      const denied = await assertCompanyWritable(payload.companyId)
      if (denied) return
      const userId = await loadOwnerUserId(payload.companyId)

      const failureAttemptId = await resolveFailureAttemptId(payload, original?.ts)
      const scope = { companyId: payload.companyId, projectId: payload.projectId, requestId: payload.requestId, attemptId: failureAttemptId }
      // Inngest deserializes AggregateError to Error in the handler argument.
      // The raw signed failure event retains the type and our cause brand.
      const descriptor = confirmedGraphResult(failure?.error ?? error, scope)
      const errorMessage = descriptor?.errorMessage ?? (error instanceof Error ? error.message : String(error))
      let persisted: PersistedCaptureResult | null = null
      if (payload.requestId) {
        try {
          const svc = requireServiceClient()
          const saved = await readPersistedCaptureResult(svc, scope, descriptor)
          if (saved && saved.state !== 'attributed') {
            persisted = saved
            await writePersistedCaptureResult(svc, scope, persisted, POST_PERSIST_FAILURE)
          }
        } catch (err) {
          console.warn('[generate-estimate] Could not reconcile the finalized generation result:', err)
        }
      }
      if (!persisted) {
        const legacy = await findPersistedResult(payload, failureAttemptId)
        if (legacy) persisted = { estimateId: legacy.estimate_id }
      }

      // Phase 92 (EVENT-02/D-05): terminal failed generate_estimate event.
      await recordPipelineEvent({
        attemptId: failureAttemptId,
        requestId: payload.requestId,
        inputType: payload.inputType ?? 'manual_text',
        step: 'generate_estimate',
        status: 'failed',
        companyId: payload.companyId,
        projectId: payload.projectId,
        userId,
        provider: null,
        ...(persisted ? {
          errorCode: POST_PERSIST_FAILURE,
          estimateId: persisted.estimateId,
          metadata: { persistedResult: true, ...(persisted.photosSkipped ? { photosSkipped: persisted.photosSkipped } : {}) },
        } : {}),
        errorMessage,
      })
      if (!persisted) {
        const ctx = {
          jobType: 'Estimate generation',
          errorMessage,
        }
        const copy = buildNotificationCopy('ai_job.failed', ctx)
        void notify({
          companyId: payload.companyId,
          userId,
          eventType: 'ai_job.failed',
          title: copy.title,
          body: copy.body,
          copyContext: ctx,
          linkUrl: `/projects/${payload.projectId}`,
          resourceType: 'project',
          resourceId: payload.projectId,
          metadata: { dedupe_key: `ai-fail-estimate-${payload.requestId}` },
        })
      }

      // quick-260705-c1y-03: additive ops alert (never-throw fire-and-forget)
      // alongside the tenant notify above — routes terminal generation failures
      // to the operator's Telegram once configured. Does not gate or alter notify().
      // 260928: tell the person who started it, on their phone, even with the
      // app closed. Web captures only (MCP callers have their own channel).
      if (!persisted && payload.channel !== 'mcp') {
        await sendEstimatePush({
          kind: 'failed',
          userId: payload.notifyUserId ?? payload.createdByUserId,
          projectId: payload.projectId,
          estimateId: null,
          attemptId: failureAttemptId,
        })
      }

      void notifyOps({
        kind: 'estimate_generation_failed',
        title: persisted ? 'Estimate saved with unfinished post-generation work' : 'Estimate generation failed after retries',
        message: `company=${payload.companyId} project=${payload.projectId} err=${errorMessage}`,
        severity: 'error',
        dedupeKey: `gen_fail:${payload.companyId}`,
        suppressWindowSec: 600,
      })
    },
  },
  async ({ event, step }) => {
    const data = event.data as EstimateGeneratePayload
    const { companyId, projectId, requestId, language, prompts, createdByUserId } = data
    const denied = await assertCompanyWritable(companyId)
    if (denied) return { skipped: true, reason: 'demo_readonly' as const }
    const inputType = data.inputType ?? 'manual_text'

    // 260806: t0 MUST be memoized through step.run.
    //
    // Inngest re-executes this handler from the top at every step boundary, so
    // a bare `Date.now()` here was re-stamped on each replay and `durationMs`
    // below measured only the LAST replay leg. Production evidence (60-day
    // window): recorded median duration_ms for generate_estimate was 0.276s
    // while the real wall clock median was 29.9s (max 280s recorded as 2.0s).
    // That bogus median then flowed into getStepMedians → the capture progress
    // bar, which saturated its final segment at ACTIVE_FILL_CAP in ~300ms and
    // then sat frozen for minutes. A memoized step.run returns the SAME value
    // on every replay, so the recorded duration is the true wall clock.
    //
    // 260821 (billing double-debit fix): attemptId's `data.attemptId ??
    // randomUUID()` fallback now ALSO lives inside this memoized step, for the
    // same reason as t0 — a bare fallback re-evaluated on every replay would
    // mint a FRESH random id on retry when the producer omitted attemptId, so
    // the record-credit-debit read-back below (keyed on attemptId) would find
    // zero rows and silently skip the debit. Memoizing returns the SAME id on
    // every replay leg.
    const { t0, ownerUserId, attemptId } = await step.run('generation-start', async () => {
      const id = data.attemptId ?? randomUUID()
      // Phase 92 (EVENT-02/D-03): the `started` event rides inside the same
      // memoized step so replays no longer append a duplicate `started` row per
      // boundary (production averaged 2.84 of them per run). Awaited rather
      // than voided because a fire-and-forget write inside step.run could be
      // cut off when the step returns; recordPipelineEvent never throws, so it
      // cannot fail the step.
      const ownerId = await loadOwnerUserId(companyId)
      await recordPipelineEvent({
        attemptId: id,
        requestId,
        inputType,
        step: 'generate_estimate',
        status: 'started',
        companyId,
        projectId,
        userId: ownerId,
      })
      return { t0: Date.now(), ownerUserId: ownerId, attemptId: id }
    })

    const trialAttempt = { companyId, projectId, attemptId }
    const trialPhotoRun = await step.run('authorize-trial-photo-estimate', () => authorizeTrialPhotoEstimate(trialAttempt))

    // Safety net: photos only reach the estimate once they have an
    // ai_description. The photos-only capture path analyzes them in the
    // analyze-photos job, but audio + photos, text + photos and WhatsApp never
    // dispatch it, so analyze whatever is still pending HERE, before the graph
    // reads the photos. A no-op when nothing is pending; never throws (the
    // helper swallows its own errors and the catch below is a second belt), so a
    // vision failure degrades to generating without that photo. Memoized, so a
    // retry of a later step never re-analyzes (and already-described photos are
    // skipped anyway). Vision cost rows stay operation_type 'vision' and are
    // debited as 'photo_batch' inside the helper; they are NOT part of the
    // 'estimate' debit read-back below.
    // Credits plan 2026-11-20: before each step that costs credits, a run with an
    // empty balance pauses here until a top-up (lib/inngest/credit-pause.ts),
    // instead of being charged for the steps so far and failing.
    const pendingPhotos = await step.run('count-pending-photos', async () => {
      const { count, error } = await requireServiceClient()
        .from('photos')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', projectId)
        .eq('company_id', companyId)
        .is('ai_description', null)
      if (error) throw new Error('Could not count pending estimate photos', { cause: error })
      return count ?? 0
    })
    const pauseCtx = { companyId, projectId, attemptId, requestId, inputType, ownerUserId: ownerUserId ?? null }
    if (pendingPhotos > 0 && !trialPhotoRun) {
      const gate = await continueOrPauseForCredits(step as unknown as StepLike, { ...pauseCtx, next: 'analyze' })
      if (gate === 'expired') return { paused: true, expired: true }
    }

    const photoAnalysis = await step.run('analyze-pending-photos', async () => {
      const { analyzePendingPhotos } = await import('@/lib/estimate/photos/analyze-pending-photos')
      return analyzePendingPhotos({ companyId, projectId, attemptId, requestId })
    })

    // Photos that could not be read are part of the outcome: the count rides on
    // the generate_estimate/succeeded journal row below and reaches the owner
    // through getAttemptOutcome (the existing "estimate ready" announcement).
    // The step result is memoized, so the number is stable across replays.
    const photosSkipped = Math.max(0, Number(photoAnalysis?.failed ?? 0) || 0)

    if (!trialPhotoRun) {
      const gate = await continueOrPauseForCredits(step as unknown as StepLike, { ...pauseCtx, next: 'generate_estimate' })
      if (gate === 'expired') return { paused: true, expired: true }
    }

    // Step 1: Shared graph invocation — checkpointed (DURABLE-02: whole graph in one step.run,
    // mirroring lib/inngest/functions/whatsapp-process.ts). A retry of step 2 will NOT re-run
    // the graph. The web/MCP adapter ingest + finalize are passthroughs; onError re-throws
    // so Inngest retry + onFailure fires on generation failure (D-02).
    const result = await step.run('orchestrate-estimate', async () => {
      const supabase = requireServiceClient()
      const adapter = makeDefaultAdapter({ companyId, supabase })
      // Phase 4d: the write path for an accepted section patch. Only reached when
      // ESTIMATOR_PATCH_REFINE is on (the graph ignores the hook otherwise).
      const graph = buildEstimateGraph(adapter, { persistPatch: persistPatchedEstimate })

      // OBS-01: unified Langfuse trace per estimate run.
      // channel from payload (mcp) or fallback to 'web' for UI path.
      // Safe-metadata rule v4.2: only project/company IDs allowed — no sensitive data.
      // Prompt/output content captured by this handler is masked centrally by the
      // LangfuseSpanProcessor in instrumentation.ts (lib/observability/langfuse-mask.ts).
      const traceChannel = (data.channel ?? 'web') as 'web' | 'mcp'
      const handler = new CallbackHandler({
        sessionId: `${traceChannel}:${projectId}`,
        userId: companyId,
        tags: [traceChannel, 'estimate-engine'],
      })

      const invokeResult = await runWithPipelineRequest(attemptId, requestId, () => graph.invoke(
        {
          companyId,
          projectId,
          channel: traceChannel,
          inputType,
          // Phase 110 (COST-01): thread the attempt id (Phase 91/92 lineage) into
          // the graph state so the generate node can build a non-LLM costContext
          // for OpenRouter cost attribution. Same id used as the Langfuse
          // correlationId below — joins the cost row to the trace + pipeline_events.
          attemptId,
          // HARD-07: thread the generation-start timestamp so any finalize TTL
          // is replay-safe. t0 now comes from a MEMOIZED step.run (260806), so
          // the value is genuinely stable across replays. Previously it was
          // re-stamped at every step boundary. The web/MCP adapter finalize is
          // a passthrough today, but the field stays consistent.
          requestedAt: t0,
          prompts: prompts && prompts.length > 0 ? prompts : undefined,
          estimateLanguage: language ?? undefined,
          // origin/dev: carry the triggering user so the service can stamp
          // created_by_user_id → drives "Prepared by" in generated PDFs.
          createdByUserId: createdByUserId ?? undefined,
        },
        {
          callbacks: [handler],
          // GUARD-04: promote the existing attemptId (Phase 91/92 lineage) to THE
          // correlation id and thread it into the Langfuse v5 trace via the runnable
          // config metadata. The langfuseSessionId/langfuseUserId tokens are the v5
          // (@langfuse/langchain@5.5.3) config-metadata form read by the CallbackHandler
          // — they also close the pre-existing OBS-03 RED. correlationId === attemptId
          // joins this trace to pipeline_events (which already carry attemptId) and to
          // any Sentry event (asResponse tags correlation_id from XtimatorError.meta).
          //
          // SAFE-METADATA rule (OBS-03 / safe-metadata v4.2): ONLY non-sensitive
          // identifiers are allowed here — no user content or secrets ever enter
          // trace metadata. This object is inert (cannot throw), so it never fails
          // or retries the generation job.
          metadata: {
            langfuseSessionId: `${traceChannel}:${projectId}`,
            langfuseUserId: companyId,
            correlationId: attemptId,
          },
          tags: [traceChannel, 'estimate-engine'],
        }
      ))

      // OBS-03 / Pitfall 3: flush Langfuse spans before the step.run returns.
      // In serverless, the process may suspend before the buffer drains naturally.
      try {
        await langfuseProcessor?.forceFlush()
      } catch (err) {
        console.warn('[generate-estimate] Could not flush generation telemetry:', err)
      }

      return invokeResult
    })

    const needsDetails = (result as { needsDetails?: boolean } | null)?.needsDetails === true
    const estimateId = needsDetails ? null : ((result as { estimateId?: string | null } | null)?.estimateId ?? null)
    const outcomeScope = { companyId, projectId, attemptId, requestId }
    const outcome = { estimateId, photosSkipped }
    const runAfterGraph = async (work: () => Promise<unknown>) => {
      try {
        await work()
      } catch (cause) {
        if (!requestId || (!estimateId && !needsDetails)) throw cause
        const errorMessage = cause instanceof Error ? cause.message : String(cause)
        throw new AggregateError([], JSON.stringify({ ...outcomeScope, ...outcome, errorMessage }), {
          cause: new RangeError(RESULT_WRITE_BRAND, { cause }),
        })
      }
    }
    if (estimateId || needsDetails) {
      if (requestId) {
        // Record early evidence when available. A metadata write failure must
        // not prevent the existing usage and debit steps from running.
        await step.run('persist-generation-outcome', async () => {
          try {
            await writePersistedCaptureResult(requireServiceClient(), outcomeScope, outcome, 'finalized')
          } catch (err) {
            console.warn('[generate-estimate] Could not mark the generation as finalized:', err)
          }
        })
      }
      await step.run('journal-persisted-result', () => recordPipelineEvent({
        attemptId, requestId, inputType, step: 'generate_estimate', status: 'started',
        companyId, projectId, userId: ownerUserId, estimateId,
        metadata: { persistedResult: true, ...(photosSkipped > 0 ? { photosSkipped } : {}) },
      }))
    }

    // Step 2: Record usage ONLY on AI success — separate step so a DB write
    // failure can retry independently. usage_events partial UNIQUE index on
    // (company_id, idempotency_key) makes this idempotent at the DB layer.
    await runAfterGraph(() => step.run('record-usage', async () => {
      const supabase = requireServiceClient()
      await recordUsage(supabase, companyId, 'estimate_generated', 1, requestId)
    }))

    // Phase 175 (bonus fix) — notifyQuotaThresholds() has had NO production
    // caller since Phase 77 (dead code — confirmed by repo-wide grep). This is
    // the ONE call site that increments the 'estimate' quota, so it's the
    // correct place to revive it. Best-effort, non-durable (deliberately NOT
    // step.run — matches the existing void notifyOps()/notify() fire-and-forget
    // posture used elsewhere in this function): a failure here must never
    // affect generation. Revives BOTH the tenant-facing quota.80pct/quota.exhausted
    // notify() calls AND (Phase 175) the platform-facing tenant_quota_exhausted
    // notifyOps() call inside notifyQuotaThresholds.
    void (async () => {
      try {
        const supabase = requireServiceClient()
        const { data: company } = await supabase
          .from('companies')
          .select('tier')
          .eq('id', companyId)
          .single()
        const tier = (company as { tier?: string } | null)?.tier ?? 'free'
        const { maxEstimatesPerMonth: limit } = await getEntitlementsForTier(tier)
        if (!limit) return // unlimited tier — no threshold to cross
        const now = new Date()
        const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
        const { data: rows } = await supabase
          .from('usage_events')
          .select('id')
          .eq('company_id', companyId)
          .eq('event_type', 'estimate_generated')
          .gte('created_at', startOfMonth.toISOString())
        const newCount = (rows ?? []).length
        // The count is read AFTER recordUsage's insert, so newCount already
        // includes this run's row (or doesn't, if recordUsage no-op'd on a
        // duplicate idempotency key) — newCount-1 approximates previousCount,
        // which is precise enough for "did we just cross 80%/100%" purposes.
        await notifyQuotaThresholds({
          companyId,
          userId: ownerUserId,
          previousCount: Math.max(0, newCount - 1),
          newCount,
          limit,
        })
      } catch {
        // best-effort — never blocks generation
      }
    })()

    // Phase 112 (CREDIT-02): fire the credit debit AFTER record-usage, in its own
    // retry-isolated step. recordCreditDebit is never-throw, so a ledger failure
    // never breaks generation; enforcement is OFF (Plan 02 flag default false), so
    // this RECORDS but never blocks. The real cost was captured deep at the provider
    // seam (void recordAICost — RESEARCH Pitfall 6), so read it BACK from
    // ai_cost_events by attemptId. The bounded read-back sleeps up to 3×150ms
    // (~450ms worst case) ONLY on the cost-miss path (the fire-and-forget cost insert
    // may not have committed yet) — acceptable for a background, never-blocking step.
    // All-null costs → realCostUsd: null (recordCreditDebit no-ops; null vs guessed 0).
    await runAfterGraph(() => step.run('record-credit-debit', async () => {
      const svc = requireServiceClient()
      let realCostUsd: number | null = null
      for (let i = 0; i < 3; i++) {
        // 260821 (billing double-debit fix): the SAME attemptId is shared by
        // transcribe-audio ('audio_minutes') and analyze-photos ('vision'),
        // both chained into this generate event — an unfiltered read-back by
        // attempt_id alone summed those ALREADY-debited rows back into the
        // 'estimate' debit (prod ledger evidence: audio cost double-counted).
        // 'estimate_retry' rows (schema-repair retry, auto-refine second pass,
        // Inngest retry) are this same seam's spend that the partial unique index
        // on (attempt_id,'estimate') would otherwise drop — sum both.
        // Scope strictly to THIS seam's own op — price_research (also shares
        // this attemptId when the graph runs price lookups) is metered by its
        // own separate debit in lib/estimate/price-research/orchestrator.ts
        // and must stay excluded here too.
        const { data } = await svc
          .from('ai_cost_events')
          .select('real_cost_usd')
          .eq('attempt_id', attemptId)
          .in('operation_type', ['estimate', 'estimate_retry'])
        const rows = (data ?? []) as { real_cost_usd: number | null }[]
        if (rows.length > 0) {
          realCostUsd = chargeableGenerationCostUsd(rows.map((r) => r.real_cost_usd))
          break
        }
        await new Promise((r) => setTimeout(r, 150))
      }
      // Credit recalibration 2026-11-19: a run that ended asking for more
      // details kept no estimate, so it is charged as an AI edit (refine
      // markup), not as a full estimate.
      const ranIntoNeedsDetails =
        (result as { needsDetails?: boolean } | null)?.needsDetails === true
      await recordCreditDebit({
        companyId,
        operationType: ranIntoNeedsDetails ? 'refine' : 'estimate',
        realCostUsd,
        attemptId,
      })
    }))

    if (requestId && (estimateId || needsDetails)) {
      await runAfterGraph(() => step.run('complete-generation-outcome', () =>
        writePersistedCaptureResult(requireServiceClient(), outcomeScope, outcome, 'completed')))
    }

    // Phase 92 (EVENT-02/D-03): terminal succeeded generate_estimate event.
    // provider left null (Open-Question 2 — not trivially in scope here, nullable).
    await recordPipelineEvent({
      attemptId,
      requestId,
      inputType,
      step: 'generate_estimate',
      status: 'succeeded',
      companyId,
      projectId,
      userId: ownerUserId,
      estimateId,
      provider: null,
      durationMs: Date.now() - t0,
      // Only when something was skipped, so the common row stays unchanged.
      ...(photosSkipped > 0 ? { metadata: { photosSkipped } } : {}),
    })

    // Phase 92 (EVENT-02/D-04, Open-Question 3): preview_redirect succeeded marker.
    // The client redirect (router.push to ?tab=estimate) is non-instrumentable per
    // D-04, so we emit this server-side logical "reached preview" terminal marker
    // from the generate succeeded path — the deterministic consequence of success.
    void recordPipelineEvent({
      attemptId,
      requestId,
      inputType,
      step: 'preview_redirect',
      status: 'succeeded',
      companyId,
      projectId,
      userId: ownerUserId,
      estimateId,
      provider: null,
      durationMs: null,
    })

    // 260928: the push the contractor waits for, delivered even when the app is
    // closed or the phone is locked. No estimate id at the end means the run
    // ended in the needs-details state (the same rule getAttemptOutcome uses).
    // Its own memoized step, so an Inngest replay never sends it twice.
    // sendEstimatePush never throws; a failed push cannot fail the generation.
    const pushUserId = data.notifyUserId ?? createdByUserId
    if (pushUserId && data.channel !== 'mcp') {
      await step.run('notify-push', async () =>
        sendEstimatePush({
          kind: needsDetails ? 'needs_details' : estimateId ? 'ready' : 'needs_details',
          userId: pushUserId,
          projectId,
          estimateId,
          attemptId,
        })
      )
    }

    // Ads tracking: the company's first AI estimate is a conversion (dormant
    // until enabled in /admin/integrations). Its own memoized step; never throws.
    if (estimateId && !needsDetails) {
      await step.run('marketing-first-estimate', () => queueFirstEstimateConversion(companyId))
    }

    // Phase 77 NOTIF-04: success notification (opt-in via DEFAULT_PREFERENCES
    // for ai_job category — both channels default OFF, so only users who
    // explicitly opt in will see this).
    try {
      const userId = await loadOwnerUserId(companyId)
      const ctx = {
        jobType: 'Estimate generation',
      }
      const copy = buildNotificationCopy('ai_job.completed', ctx)
      void notify({
        companyId,
        userId,
        eventType: 'ai_job.completed',
        title: copy.title,
        body: copy.body,
        copyContext: ctx,
        linkUrl: `/projects/${projectId}`,
        resourceType: 'project',
        resourceId: projectId,
        metadata: { dedupe_key: `ai-ok-estimate-${requestId}` },
      })
    } catch {
      /* best-effort */
    }

    if (trialPhotoRun) {
      await step.run('release-trial-photo-estimate', () => releaseTrialPhotoEstimate(trialAttempt))
    }
    return result
  }
)
