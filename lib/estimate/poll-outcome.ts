/**
 * 260707-hhp (P1 client half / Wave 2): DB-truth outcome watcher for the
 * dispatch-and-watch capture rewire. Once a path dispatches its server-side
 * chain (startRecordingPipeline / createTextRecording autoGenerateEstimate /
 * analyze-photos autoGenerateEstimate), the client no longer orchestrates the
 * remaining steps — it only WATCHES for the outcome. This makes the browser
 * disposable: closing the tab / locking the phone can no longer orphan a
 * generation, because the server-side chain (Plan 01) owns it.
 *
 * 260707-lyq (P4 Wave 2): journal-first. Production evidence (attempt
 * 8a0c13e8, 2026-07-07 19:45 UTC) showed the plain DB-truth poll below can be
 * fooled by a ghost estimate — a transient row that a later auto-refine step
 * deletes. When `attemptId` is supplied, each tick reads the journal FIRST
 * via `getAttemptOutcome` (lib/actions/attempt-outcome.ts, Wave 1) — the only
 * source that can tell "succeeded, durably" apart from "succeeded, then
 * vanished":
 *   - completed / needs_details / failed are journal-authoritative and end
 *     the poll immediately (failed surfaces the server's REAL error_message
 *     within ~1 tick instead of waiting out the 6-minute timeout).
 *   - pending fires `onStageProgress(lastStep)` (stage progression now comes
 *     from the journal, not a separate recordings/transcript query) and
 *     falls through to the estimates/projects fallback below — belt-and-
 *     braces for a journal-read failure.
 *   - unauthorized (a scoping edge, e.g. a stale claims read) is treated as
 *     pending — it must never fail the UI.
 * A request-scoped poll skips the project-wide fallback to avoid adopting a
 * different request's estimate while waiting for its own journal result.
 * The fallback's own `awaiting_details` branch is SKIPPED when `attemptId` is
 * present: it's a known stale-status false positive (a project row left at
 * status='awaiting_details' from a PRIOR attempt would otherwise fire
 * immediately on a brand-new, still-pending retry) — the journal owns vague
 * detection now. The fallback's `completed` branch (a genuinely new current
 * estimate id) still stays as belt-and-braces.
 *
 * Client-safe (imports the browser Supabase client) — usable from
 * components/capture/capture-recorder.tsx. `getAttemptOutcome` is a server
 * action; calling it from this client module is the intended Next.js pattern.
 */
import { createClient } from '@/lib/supabase/client'
import { getAttemptOutcome } from '@/lib/actions/attempt-outcome'
import type { GeneratePhaseProgress, GeneratePhaseVisit } from '@/lib/estimate/generation-phases'
import type { StepTiming } from '@/lib/estimate/progress-model'

export type EstimateOutcome =
  | { state: 'completed'; estimateId: string; photosSkipped?: number }
  // QUICK-psh-02: reason/questions forward the AttemptOutcome needs_details
  // enrichment (lib/actions/attempt-outcome.ts) — absent when the journal path
  // wasn't used, the enrichment read missed, or the fallback DB-truth check
  // below fired instead (it can never know the classification).
  | { state: 'awaiting_details'; reason?: string; questions?: string[] }
  | { state: 'failed'; step: string; reason: string; creditBlocked?: true; retrySameRequest?: true }
  // Credits plan 2026-11-20: paused for credits; poll again after a top-up.
  | { state: 'paused'; next: 'analyze' | 'generate_estimate'; expiresAt: string | null; completedSteps: string[] }
  | { state: 'timeout' }

/**
 * 260707-o7a: journal-derived progress payload forwarded on every `pending`
 * tick — drives the capture checklist (lib/estimate/progress-model.ts).
 */
export interface StageProgress {
  /** Step of the last journal row (started OR succeeded), null before any row. */
  lastStep: string | null
  /** Steps with a `succeeded` event, in journal order. */
  completedSteps: string[]
  /** created_at of the latest `started` event without a matching `succeeded`. */
  activeStepStartedAt: string | null
  /**
   * Phase 168 (PHOTO-02 UI half): analyze-step coverage counts forwarded from
   * the journal's analyze/succeeded metadata (168-01, exact key names) via
   * getAttemptOutcome — absent for non-photo capture modes or before the
   * analyze step's succeeded event lands.
   */
  analyzedCount?: number
  totalCount?: number
  failedCount?: number
  /**
   * 260806: journal-reported sub-phase of the `generate_estimate` step, so the
   * overlay can narrate what generation is actually doing instead of showing
   * one static label for what is usually minutes of work. Absent until the
   * first phase row lands (and for attempts that predate phase reporting).
   */
  generatePhase?: GeneratePhaseProgress
  /** 260927: per-step first-started / first-succeeded timestamps (checklist durations). */
  stepTimings?: StepTiming[]
  /** 260927: every generate sub-phase visit so far, with its reported detail. */
  phaseVisits?: GeneratePhaseVisit[]
}

/**
 * Pure decision core — exported for tests. `previousEstimateId` distinguishes
 * a NEW current estimate (created by THIS attempt's dispatch) from one that
 * already existed before dispatch (e.g. an edit-mode rerun where a current
 * estimate already exists) — only a genuinely new id counts as completion.
 *
 * Used ONLY as the fallback path's decision core (see module doc) — never
 * itself produces a `failed` outcome (that only comes from the journal).
 */
export function evaluateOutcomeTick(input: {
  currentEstimateId: string | null
  projectStatus: string | null
  previousEstimateId: string | null
}): EstimateOutcome | null {
  if (input.currentEstimateId && input.currentEstimateId !== input.previousEstimateId) {
    return { state: 'completed', estimateId: input.currentEstimateId }
  }
  if (input.projectStatus === 'awaiting_details') return { state: 'awaiting_details' }
  return null
}

/** Single-shot read of the project's current estimate id (or null). Used to
 * capture the pre-dispatch baseline that `evaluateOutcomeTick` compares against. */
export async function getCurrentEstimateId(projectId: string): Promise<string | null> {
  const supabase = createClient()
  const { data } = await supabase
    .from('estimates')
    .select('id')
    .eq('project_id', projectId)
    .eq('is_current', true)
    .maybeSingle()
  return (data as { id?: string } | null)?.id ?? null
}

/** Like getCurrentEstimateId, but THROWS on a read error instead of returning
 * null. "Edit with AI" uses it to choose refine (an estimate exists) vs generate
 * (none exists): a failed read must never be mistaken for "no estimate", or the
 * popup would regenerate the estimate from scratch. */
export async function getCurrentEstimateIdOrThrow(projectId: string): Promise<string | null> {
  const supabase = createClient()
  const { data, error } = await supabase
    .from('estimates')
    .select('id')
    .eq('project_id', projectId)
    .eq('is_current', true)
    .maybeSingle()
  if (error) throw new Error(`Could not read the current estimate: ${error.message}`)
  return (data as { id?: string } | null)?.id ?? null
}

/** Abort-aware sleep — rejects with a DOMException named 'AbortError' on
 * signal abort, matching pollJob's (hooks/use-job-status.ts) convention. */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Polls for the outcome of a dispatched generation chain. Every `intervalMs`:
 * when `attemptId` is supplied, reads the journal FIRST (see module doc) —
 * otherwise (or on a journal `pending`/`unauthorized`) falls through to the
 * DB-truth estimates/projects check. Individual tick errors (flaky mobile
 * network) are swallowed — a failed tick is simply skipped, retried on the
 * next interval. Only an aborted signal or the timeout (an idle window that
 * journal activity restarts, capped by `maxTotalMs`) end the loop
 * early (-> `{ state: 'timeout' }`).
 */
export async function pollEstimateOutcome(opts: {
  projectId: string
  previousEstimateId: string | null
  signal: AbortSignal
  /**
   * Default 6 minutes. 260927: with an `attemptId`, this is an IDLE window,
   * not a hard deadline: every new journal row (the server reports each
   * phase, and now each drafted section) restarts it. A big estimate that is
   * visibly progressing is never cut off at six minutes; a silent one still is.
   */
  timeoutMs?: number
  /** 260927: absolute ceiling however active the journal is. Default 20 minutes. */
  maxTotalMs?: number
  /** Default 2.5 seconds. */
  intervalMs?: number
  /**
   * 260707-lyq (P4): when supplied, each tick reads `getAttemptOutcome`
   * FIRST — completed/needs_details/failed are journal-authoritative and end
   * the poll immediately; pending/unauthorized fall through to the fallback
   * below (see module doc for the full precedence + stale-status rationale).
   */
  attemptId?: string
  /** Follow a single dispatch within the attempt, including across a browser handoff. */
  requestId?: string
  /** Require the specific attempt's journal when another run could change the same project. */
  requireAttemptResult?: boolean
  /**
   * Fires on every tick the journal read comes back `pending`, with the
   * journal-derived {@link StageProgress} payload (lastStep for stage
   * progression + completedSteps/activeStepStartedAt for the real progress
   * bar) — stage progression derives from this instead of a separate
   * recordings/transcript query.
   */
  onStageProgress?: (progress: StageProgress) => void
}): Promise<EstimateOutcome> {
  const {
    projectId,
    previousEstimateId,
    signal,
    timeoutMs = 6 * 60_000,
    maxTotalMs = 20 * 60_000,
    intervalMs = 2_500,
    attemptId,
    requestId,
    requireAttemptResult = false,
    onStageProgress,
  } = opts
  if ((requireAttemptResult || requestId) && !attemptId) throw new Error('An attempt ID is required for journal-only polling')
  const startedAt = Date.now()
  // 260927: heartbeat. The newest journal row seen so far; when it changes,
  // the server is demonstrably still working and the idle window restarts.
  let lastActivityAt = startedAt
  let lastEventAt: string | null | undefined

  while (true) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    const now = Date.now()
    if (now - lastActivityAt > timeoutMs || now - startedAt > maxTotalMs) return { state: 'timeout' }

    try {
      if (attemptId) {
        const attemptOutcome = requestId
          ? await getAttemptOutcome(attemptId, requestId)
          : await getAttemptOutcome(attemptId)
        if (attemptOutcome.state === 'completed') {
          return {
            state: 'completed',
            estimateId: attemptOutcome.estimateId,
            ...(attemptOutcome.photosSkipped ? { photosSkipped: attemptOutcome.photosSkipped } : {}),
          }
        }
        if (attemptOutcome.state === 'needs_details') {
          return {
            state: 'awaiting_details',
            reason: attemptOutcome.reason,
            questions: attemptOutcome.questions,
          }
        }
        if (attemptOutcome.state === 'failed') {
          return {
            state: 'failed',
            step: attemptOutcome.step,
            reason: attemptOutcome.reason,
            ...(attemptOutcome.creditBlocked ? { creditBlocked: true as const } : {}),
            ...(attemptOutcome.retrySameRequest ? { retrySameRequest: true as const } : {}),
          }
        }
        if (attemptOutcome.state === 'paused') {
          return {
            state: 'paused',
            next: attemptOutcome.next,
            expiresAt: attemptOutcome.expiresAt,
            completedSteps: attemptOutcome.completedSteps,
          }
        }
        if (attemptOutcome.state === 'pending') {
          if (attemptOutcome.lastEventAt && attemptOutcome.lastEventAt !== lastEventAt) {
            lastEventAt = attemptOutcome.lastEventAt
            lastActivityAt = Date.now()
          }
          onStageProgress?.({
            lastStep: attemptOutcome.lastStep,
            completedSteps: attemptOutcome.completedSteps,
            activeStepStartedAt: attemptOutcome.activeStepStartedAt,
            analyzedCount: attemptOutcome.analyzedCount,
            totalCount: attemptOutcome.totalCount,
            failedCount: attemptOutcome.failedCount,
            generatePhase: attemptOutcome.generatePhase,
            stepTimings: attemptOutcome.stepTimings,
            phaseVisits: attemptOutcome.phaseVisits,
          })
        }
        // 'unauthorized' — a scoping edge (e.g. a stale claims read); never
        // fail the UI on it. Falls through silently to the DB-truth check.
      }

      if (!requireAttemptResult && !requestId) {
        const supabase = createClient()
        const [estRes, projRes] = await Promise.all([
          supabase
            .from('estimates')
            .select('id')
            .eq('project_id', projectId)
            .eq('is_current', true)
            .maybeSingle(),
          supabase.from('projects').select('status').eq('id', projectId).maybeSingle(),
        ])

        const currentEstimateId = (estRes.data as { id?: string } | null)?.id ?? null
        const projectStatus = (projRes.data as { status?: string } | null)?.status ?? null

        const outcome = evaluateOutcomeTick({ currentEstimateId, projectStatus, previousEstimateId })
        // The project status can describe a different attempt when journal polling is active.
        if (outcome && !(attemptId && outcome.state === 'awaiting_details')) return outcome
      }
    } catch {
      // Transient network error (mobile cell handoff) — skip this tick, retry next interval.
    }

    await abortableSleep(intervalMs, signal)
  }
}
