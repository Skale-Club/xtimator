import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingColumnError } from '@/lib/estimate/ai-meta'

type AttemptJournalRow = {
  step: string
  status: string
  error_code?: string | null
  created_at?: string
  metadata?: Record<string, unknown> | null
}

export function journalRequestId(row: AttemptJournalRow): string | undefined {
  const id = row.metadata?.requestId
  return typeof id === 'string' && id ? id : undefined
}

export const POST_PERSIST_FAILURE = 'post_persist_failed'

export type CaptureResultScope = {
  companyId: string
  projectId: string
  attemptId: string
  requestId: string
}

type PersistedResultState = 'finalized' | 'completed' | typeof POST_PERSIST_FAILURE
export type PersistedCaptureResult = {
  estimateId: string | null
  photosSkipped?: number
  reason?: string
  questions?: string[]
}

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function resultState(value: unknown): PersistedResultState | undefined {
  if (value === 'finalized' || value === 'completed' || value === POST_PERSIST_FAILURE) return value
}

/** Mark the exact validated result after the graph has finished. Draft attribution alone is never terminal. */
export async function writePersistedCaptureResult(
  svc: SupabaseClient,
  scope: CaptureResultScope,
  outcome: PersistedCaptureResult,
  state: PersistedResultState,
) {
  const { companyId, projectId, attemptId, requestId } = scope
  const { estimateId, photosSkipped } = outcome
  if (estimateId) {
    const { data, error } = await svc.from('estimates').select('id,ai_meta')
      .eq('id', estimateId).eq('company_id', companyId).eq('project_id', projectId)
      .eq('generation_staged', false).maybeSingle()
    if (error && isMissingColumnError(error, ['ai_meta'])) return
    if (error || !data) throw new Error('Could not read the finalized generated estimate.', { cause: error })
    const meta = jsonObject(data.ai_meta)
    if ((meta.captureAttemptId && meta.captureAttemptId !== attemptId) ||
      (meta.generationRequestId && meta.generationRequestId !== requestId)) {
      throw new Error('The finalized estimate belongs to a different generation request.')
    }
    const prior = jsonObject(meta.generationResult)
    if (prior.estimateId === estimateId &&
      (prior.state === state || prior.state === 'completed' || (state === 'finalized' && prior.state === POST_PERSIST_FAILURE))) return
    const { data: saved, error: saveError } = await svc.from('estimates').update({
      ai_meta: {
        v: 1, ...meta, captureAttemptId: attemptId, generationRequestId: requestId,
        generationResult: { estimateId, state, ...(photosSkipped ? { photosSkipped } : {}) },
      },
    }).eq('id', estimateId).eq('company_id', companyId).eq('project_id', projectId)
      .eq('generation_staged', false).select('id').maybeSingle()
    if (saveError || !saved) throw new Error('Could not save the finalized generation result.', { cause: saveError })
    return
  }

  const { data, error } = await svc.from('projects').select('needs_details')
    .eq('id', projectId).eq('company_id', companyId).eq('status', 'awaiting_details').maybeSingle()
  if (error && isMissingColumnError(error, ['needs_details'])) return
  if (error || !data) throw new Error('Could not read the finalized needs-details result.', { cause: error })
  const previous = jsonObject(data.needs_details)
  const details = previous.attempt_id === attemptId && previous.request_id === requestId ? previous : {}
  if (details.generation_state === state || details.generation_state === 'completed' ||
    (state === 'finalized' && details.generation_state === POST_PERSIST_FAILURE)) return
  const { data: saved, error: saveError } = await svc.from('projects').update({
    needs_details: { created_at: new Date().toISOString(), ...details, attempt_id: attemptId, request_id: requestId, generation_state: state },
  }).eq('id', projectId).eq('company_id', companyId).eq('status', 'awaiting_details').select('id').maybeSingle()
  if (saveError || !saved) throw new Error('Could not save the finalized needs-details result.', { cause: saveError })
}

/** Read only output attributed to this dispatch, even when all journal writes are missing. */
export async function readPersistedCaptureResult(
  svc: SupabaseClient,
  scope: CaptureResultScope,
  // Used only after the worker reports a typed error from writing the final
  // result. Require the actual graph result ID and the full saved attribution.
  verifiedOutcome?: PersistedCaptureResult,
): Promise<(PersistedCaptureResult & { state: PersistedResultState | 'attributed' }) | null> {
  const { companyId, projectId, attemptId, requestId } = scope
  const { data, error } = await svc.from('estimates').select('id,ai_meta')
    .eq('company_id', companyId).eq('project_id', projectId).eq('is_current', true)
    .eq('generation_staged', false).eq('ai_meta->>captureAttemptId', attemptId)
    .eq('ai_meta->>generationRequestId', requestId).maybeSingle()
  if (error && !isMissingColumnError(error, ['ai_meta'])) throw error
  const meta = jsonObject(data?.ai_meta)
  const result = jsonObject(meta.generationResult)
  const estimateMatches = typeof data?.id === 'string' && meta.captureAttemptId === attemptId && meta.generationRequestId === requestId
  const state = estimateMatches && (result.estimateId === data.id ? resultState(result.state) : undefined)
  if (state) {
    const photosSkipped = result.photosSkipped
    return { state, estimateId: data.id, ...(typeof photosSkipped === 'number' && photosSkipped > 0 ? { photosSkipped } : {}) }
  }
  if (estimateMatches && verifiedOutcome?.estimateId === data.id) {
    return { ...verifiedOutcome, estimateId: data.id, state: 'finalized' }
  }
  const attributed = estimateMatches ? { estimateId: data.id, state: 'attributed' as const } : null

  const { data: project, error: projectError } = await svc.from('projects').select('needs_details')
    .eq('id', projectId).eq('company_id', companyId).eq('status', 'awaiting_details').maybeSingle()
  if (projectError && !isMissingColumnError(projectError, ['needs_details'])) throw projectError
  const details = jsonObject(project?.needs_details)
  const detailsState = resultState(details.generation_state) ?? (verifiedOutcome?.estimateId === null ? 'finalized' : 'attributed')
  if (details.attempt_id !== attemptId || details.request_id !== requestId) return attributed
  return {
    state: detailsState, estimateId: null,
    ...(typeof details.reason === 'string' ? { reason: details.reason } : {}),
    ...(Array.isArray(details.questions) ? { questions: details.questions.filter((q): q is string => typeof q === 'string') } : {}),
  }
}

export function hasPersistedResult(row: AttemptJournalRow): boolean {
  return row.step === 'generate_estimate' && row.metadata?.persistedResult === true
}

export function activeCreditPause<T extends AttemptJournalRow>(rows: T[]): T | undefined {
  const generation = rows.findLast((row) => row.step === 'generate_estimate' && row.status !== 'failed')
  if (generation?.status === 'started' && generation.error_code === 'awaiting_credits') return generation
}

export function latestAttemptFailure<T extends AttemptJournalRow>(rows: T[]): T | undefined {
  const lastWork = rows.findLast((row) => row.status !== 'failed')
  return rows.findLast((row) => {
    if (row.status !== 'failed' || row.error_code === 'client_reported') return false
    if (row.error_code !== 'watchdog_timeout') return true
    const stalledSince = row.metadata?.stalledSince
    return !lastWork?.created_at || typeof stalledSince !== 'string' || lastWork.created_at <= stalledSince
  })
}

/** Rows are ordered oldest first. A late event does not make an old request current. */
export function currentAttemptRows<T extends AttemptJournalRow>(rows: T[], requestId?: string): T[] {
  if (!requestId) {
    const seen = new Set<string>()
    for (const row of rows) {
      const id = journalRequestId(row)
      if (id && !seen.has(id)) {
        seen.add(id)
        requestId = id
      }
    }
  }
  if (requestId) return rows.filter((row) => journalRequestId(row) === requestId)

  // Before request IDs were journaled, a fresh step start after a real
  // terminal row is the only recorded boundary between retries.
  let terminal = -1
  let first = 0
  for (const [index, row] of rows.entries()) {
    if (row.status === 'started' && !row.error_code && !row.metadata?.phase && !row.metadata?.resumed && terminal >= first) {
      first = terminal + 1
    }
    if ((row.status === 'failed' && row.error_code !== 'client_reported') ||
      (row.step === 'generate_estimate' && row.status === 'succeeded')) {
      terminal = index
    }
  }
  return rows.slice(first)
}
