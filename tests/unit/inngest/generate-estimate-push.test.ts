import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/billing/trial-photo-estimates', () => ({
  authorizeTrialPhotoEstimate: vi.fn().mockResolvedValue(false),
  releaseTrialPhotoEstimate: vi.fn().mockResolvedValue(undefined),
}))

import { serializeError, StepError } from 'inngest'
import type { PipelineEventInput } from '@/lib/observability/pipeline-events'

/**
 * 260928: the generate-estimate job pushes the outcome to the person who
 * started the capture (lib/notifications/estimate-push.ts), in its own
 * memoized step, and never for MCP callers.
 */

const mockSendEstimatePush = vi.fn().mockResolvedValue({ sent: 1, removed: 0 })
vi.mock('@/lib/notifications/estimate-push', () => ({
  sendEstimatePush: (...args: unknown[]) => mockSendEstimatePush(...args),
}))

const mockRecordUsage = vi.fn().mockResolvedValue(undefined)
const mockNotifyQuotaThresholds = vi.fn().mockResolvedValue(undefined)
const mockRecordCreditDebit = vi.fn().mockResolvedValue(undefined)
const mockGetEntitlementsForTier = vi.fn().mockResolvedValue({ maxEstimatesPerMonth: null })
const mockRecordPipelineEvent = vi.fn().mockResolvedValue(undefined)
const mockNotify = vi.fn().mockResolvedValue(undefined)
const mockNotifyOps = vi.fn().mockResolvedValue(undefined)
const mockBuildNotificationCopy = vi.fn((..._args: unknown[]) => ({ title: 't', body: 'b' }))
const mockGraphInvoke = vi.fn().mockResolvedValue({ estimateId: 'est-1' })
const mockAnalyzePending = vi.fn().mockResolvedValue({ pending: 0, analyzed: 0, failed: 0 })
type FixtureRow = Record<string, unknown>
const savedEstimates = new Map<string, FixtureRow>()
const project = { id: 'project-1', company_id: 'company-1', status: 'awaiting_details', needs_details: null as unknown }
let dropJournal = false
const shouldRejectOutcomeWrite = vi.fn<(state: unknown) => boolean>().mockReturnValue(false)

vi.mock('@/lib/estimate/photos/analyze-pending-photos', () => ({
  analyzePendingPhotos: (...args: unknown[]) => mockAnalyzePending(...args),
}))
vi.mock('@/lib/inngest/client', () => ({
  inngest: {
    createFunction: (opts: unknown, handler: unknown) => ({ opts, handler }),
  },
}))
vi.mock('@/lib/demo/guard', () => ({
  assertCompanyWritable: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/lib/estimate/adapters/default', () => ({
  makeDefaultAdapter: vi.fn().mockReturnValue({
    channel: 'web',
    ingest: vi.fn().mockResolvedValue({}),
    finalize: vi.fn().mockResolvedValue({}),
    onError: vi.fn().mockRejectedValue(new Error('generation_failed')),
  }),
}))
vi.mock('@/lib/estimate/graph', () => ({
  buildEstimateGraph: vi.fn().mockReturnValue({
    invoke: async (input: { companyId: string; projectId: string; attemptId: string }, ...args: unknown[]) => {
      const result = await mockGraphInvoke(input, ...args)
      if (result?.estimateId) {
        const { getPipelineRequestId } = await import('@/lib/observability/pipeline-request')
        savedEstimates.set(result.estimateId, {
          id: result.estimateId, company_id: input.companyId, project_id: input.projectId,
          is_current: true, generation_staged: false,
          ai_meta: { captureAttemptId: input.attemptId, generationRequestId: getPipelineRequestId(input.attemptId) },
        })
      }
      return result
    },
  }),
}))
vi.mock('@/lib/quota', () => ({
  recordUsage: (...args: unknown[]) => mockRecordUsage(...args),
  notifyQuotaThresholds: (...args: unknown[]) => mockNotifyQuotaThresholds(...args),
}))
vi.mock('@/lib/entitlements-server', () => ({
  getEntitlementsForTier: (...args: unknown[]) => mockGetEntitlementsForTier(...args),
}))
vi.mock('@/lib/billing/credit-ledger', () => ({
  recordCreditDebit: (...args: unknown[]) => mockRecordCreditDebit(...args),
}))
vi.mock('@/lib/notifications/dispatch', () => ({
  notify: (...args: unknown[]) => mockNotify(...args),
}))
vi.mock('@/lib/notifications/copy', () => ({
  buildNotificationCopy: (...args: unknown[]) => mockBuildNotificationCopy(...args),
}))
vi.mock('@/lib/observability/pipeline-events', () => ({
  recordPipelineEvent: (...args: unknown[]) => mockRecordPipelineEvent(...args),
}))
vi.mock('@/lib/observability/ops-alert', () => ({
  notifyOps: (...args: unknown[]) => mockNotifyOps(...args),
}))
// The 'orchestrate-estimate' step constructs a Langfuse CallbackHandler and
// flushes langfuseProcessor directly (not through the mocked graph) — stub
// both so the real handler body can run without a network call.
vi.mock('@langfuse/langchain', () => ({
  CallbackHandler: class {
    constructor(..._args: unknown[]) {}
  },
}))
vi.mock('@/instrumentation', () => ({
  langfuseProcessor: null,
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: 'user-7' } } }) } }),
}))
vi.mock('@/lib/queries/active-company', () => ({ getActiveCompanyId: async () => 'company-1' }))


function storedRows(rows: () => FixtureRow[]) {
  function query(update?: FixtureRow) {
    const filters = new Map<string, unknown>()
    const chain = {
      eq: (key: string, value: unknown) => { filters.set(key, value); return chain },
      select: () => chain,
      maybeSingle: async () => {
        const row = rows().find((r) => [...filters].every(([key, value]) => {
          const [field, jsonKey] = key.split('->>')
          return (jsonKey ? (r[field] as FixtureRow | undefined)?.[jsonKey] : r[field]) === value
        }))
        if (row && update) {
          const state = (update.ai_meta as { generationResult?: { state?: string } } | undefined)?.generationResult?.state
          if (shouldRejectOutcomeWrite(state)) return { data: null, error: { message: 'Outcome write unavailable' } }
          Object.assign(row, update)
        }
        return { data: row ?? null, error: null }
      },
    }
    return chain
  }
  return { select: () => query(), update: (data: FixtureRow) => query(data) }
}

function makeSvc() {
  return {
    from: (table: string) => {
      if (table === 'photos') {
        const chain = { select: () => chain, eq: () => chain, is: async () => ({ count: 0 }) }
        return chain
      }
      if (table === 'companies') {
        return { select: () => ({ eq: () => ({ single: async () => ({ data: { user_id: 'owner-1', tier: 'free' } }) }) }) }
      }
      if (table === 'ai_cost_events') {
        const chain = {
          eq: () => chain,
          in: () => chain,
          then: (resolve: (v: { data: unknown[] }) => unknown) => Promise.resolve({ data: [{ real_cost_usd: 0 }] }).then(resolve),
        }
        return { select: () => chain }
      }
      if (table === 'pipeline_events') {
        const filters = new Map<string, string>()
        const journal = () => (dropJournal ? [] : mockRecordPipelineEvent.mock.calls)
          .map(([input], index) => {
            const event = input as PipelineEventInput
            return {
              attempt_id: event.attemptId, company_id: event.companyId, project_id: event.projectId,
              step: event.step, status: event.status, estimate_id: event.estimateId, error_code: event.errorCode,
              error_message: event.errorMessage, created_at: new Date(index * 1000).toISOString(),
              metadata: { ...event.metadata, requestId: event.requestId },
              'metadata->>requestId': event.requestId,
              'metadata->>persistedResult': event.metadata?.persistedResult ? 'true' : null,
            } as Record<string, unknown>
          })
          .filter((row) => [...filters].every(([key, value]) => row[key] === value))
        const query = {
          eq: (key: string, value: string) => { filters.set(key, value); return query },
          order: () => query,
          limit: () => query,
          maybeSingle: async () => ({ data: journal().at(-1) ?? null }),
          then: (resolve: (result: { data: Record<string, unknown>[] }) => unknown) => resolve({ data: journal() }),
        }
        return { select: () => query }
      }
      if (table === 'estimates') return storedRows(() => [...savedEstimates.values()])
      if (table === 'projects') return storedRows(() => [project])
      return { insert: async () => ({ error: null }) }
    },
  }
}

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => null,
  requireServiceClient: () => makeSvc(),
}))

function makeReplayStep(cache: Map<string, unknown>) {
  return {
    ids: [] as string[],
    run: async function (id: string, fn: () => unknown) {
      this.ids.push(id)
      if (cache.has(id)) return cache.get(id)
      const result = await fn()
      cache.set(id, result)
      return result
    },
  }
}

async function load() {
  const { generateEstimateJob } = await import('@/lib/inngest/functions/generate-estimate')
  return generateEstimateJob as unknown as {
    opts: { onFailure: (args: { event: unknown; error: unknown }) => Promise<void> }
    handler: (args: { event: unknown; step: ReturnType<typeof makeReplayStep> }) => Promise<unknown>
  }
}

const event = (extra: Record<string, unknown> = {}) => ({
  data: { companyId: 'company-1', projectId: 'project-1', requestId: 'req-1', attemptId: 'att-1', channel: 'web', ...extra },
})

describe('generate-estimate push (260928)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dropJournal = false
    savedEstimates.clear()
    project.needs_details = null
    shouldRejectOutcomeWrite.mockReset().mockReturnValue(false)
    mockRecordUsage.mockResolvedValue(undefined)
    mockGetEntitlementsForTier.mockResolvedValue({ maxEstimatesPerMonth: null })
  })

  it('pushes "ready" with the estimate to the user who started the capture', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-9' })
    const fn = await load()
    await fn.handler({ event: event({ notifyUserId: 'user-7' }), step: makeReplayStep(new Map()) })
    expect(mockSendEstimatePush).toHaveBeenCalledWith({
      kind: 'ready',
      userId: 'user-7',
      projectId: 'project-1',
      estimateId: 'est-9',
      attemptId: 'att-1',
    })
  })

  it('pushes "needs details" when no estimate survived the run', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: null })
    const fn = await load()
    await fn.handler({ event: event({ notifyUserId: 'user-7' }), step: makeReplayStep(new Map()) })
    expect(mockSendEstimatePush).toHaveBeenCalledWith(expect.objectContaining({ kind: 'needs_details', estimateId: null }))
  })

  it('pushes "needs details" and journals no id when the run ended needs-details, even if state still carries an id', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'deleted-est', needsDetails: true })
    const fn = await load()
    await fn.handler({ event: event({ notifyUserId: 'user-7' }), step: makeReplayStep(new Map()) })
    expect(mockSendEstimatePush).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'needs_details', estimateId: null })
    )
    const succeeded = mockRecordPipelineEvent.mock.calls
      .map((c) => c[0] as { step: string; status: string; estimateId: string | null })
      .filter((e) => e.status === 'succeeded')
    expect(succeeded.length).toBeGreaterThan(0)
    for (const e of succeeded) expect(e.estimateId).toBeNull()
  })

  it('journals how many photos could not be read on the succeeded row, once, even on replay', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-9' })
    mockAnalyzePending.mockResolvedValue({ pending: 3, analyzed: 1, failed: 2 })
    const fn = await load()
    const cache = new Map<string, unknown>()
    await fn.handler({ event: event(), step: makeReplayStep(cache) })
    await fn.handler({ event: event(), step: makeReplayStep(cache) })
    expect(mockAnalyzePending).toHaveBeenCalledTimes(1)
    const succeeded = mockRecordPipelineEvent.mock.calls
      .map((c) => c[0] as { step: string; status: string; metadata?: Record<string, unknown> })
      .filter((e) => e.step === 'generate_estimate' && e.status === 'succeeded')
    expect(succeeded.length).toBeGreaterThan(0)
    for (const e of succeeded) expect(e.metadata).toEqual({ photosSkipped: 2 })
  })

  it('leaves the succeeded row without metadata when every photo was read', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-9' })
    mockAnalyzePending.mockResolvedValue({ pending: 1, analyzed: 1, failed: 0 })
    const fn = await load()
    await fn.handler({ event: event(), step: makeReplayStep(new Map()) })
    const succeeded = mockRecordPipelineEvent.mock.calls
      .map((c) => c[0] as { step: string; status: string; metadata?: unknown })
      .filter((e) => e.step === 'generate_estimate' && e.status === 'succeeded')
    for (const e of succeeded) expect(e.metadata).toBeUndefined()
  })

  it('threads inputType into the graph input', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-9' })
    const fn = await load()
    await fn.handler({ event: event({ inputType: 'audio' }), step: makeReplayStep(new Map()) })
    expect(mockGraphInvoke.mock.calls[0][0]).toMatchObject({ inputType: 'audio' })
    mockGraphInvoke.mockClear()
    await fn.handler({ event: event(), step: makeReplayStep(new Map()) })
    expect(mockGraphInvoke.mock.calls[0][0]).toMatchObject({ inputType: 'manual_text' })
  })

  it('passes the patch-refine persistence hook into the graph (Phase 4d)', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-9' })
    const { buildEstimateGraph } = await import('@/lib/estimate/graph')
    const { persistPatchedEstimate } = await import('@/lib/services/persist-patched-estimate')
    vi.mocked(buildEstimateGraph).mockClear()
    const fn = await load()
    await fn.handler({ event: event(), step: makeReplayStep(new Map()) })
    expect(vi.mocked(buildEstimateGraph).mock.calls[0][1]).toEqual({ persistPatch: persistPatchedEstimate })
  })

  it('never pushes twice when Inngest replays the handler', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-9' })
    const fn = await load()
    const cache = new Map<string, unknown>()
    await fn.handler({ event: event({ notifyUserId: 'user-7' }), step: makeReplayStep(cache) })
    await fn.handler({ event: event({ notifyUserId: 'user-7' }), step: makeReplayStep(cache) })
    expect(mockSendEstimatePush).toHaveBeenCalledTimes(1)
  })

  it('does not push for MCP callers or when nobody is known to have started it', async () => {
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-9' })
    const fn = await load()
    await fn.handler({ event: event({ notifyUserId: 'user-7', channel: 'mcp' }), step: makeReplayStep(new Map()) })
    await fn.handler({ event: event(), step: makeReplayStep(new Map()) })
    expect(mockSendEstimatePush).not.toHaveBeenCalled()
  })

  it('pushes "failed" from onFailure', async () => {
    const fn = await load()
    await fn.opts.onFailure({
      event: { data: { event: event({ notifyUserId: 'user-7' }) } },
      error: new Error('boom'),
    })
    expect(mockSendEstimatePush).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'failed', userId: 'user-7', projectId: 'project-1', attemptId: 'att-1' })
    )
  })

  it('recovers the completed estimate after all journal writes are lost', async () => {
    const { getAttemptOutcome } = await import('@/lib/actions/attempt-outcome')
    dropJournal = true
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-saved' })
    const fn = await load()
    await fn.handler({ event: event(), step: makeReplayStep(new Map()) })

    expect(mockRecordUsage).toHaveBeenCalledTimes(1)
    expect(mockRecordCreditDebit).toHaveBeenCalledTimes(1)
    expect(await getAttemptOutcome('att-1', 'req-1', 'project-1')).toEqual({ state: 'completed', estimateId: 'est-saved' })
    expect(await getAttemptOutcome('att-1', 'req-1', 'other-project')).toMatchObject({ state: 'pending' })
    expect(await getAttemptOutcome('att-1', 'other-request', 'project-1')).toMatchObject({ state: 'pending' })
  })

  it('preserves the exact saved estimate when markers are lost and accounting exhausts retries', async () => {
    const { getAttemptOutcome } = await import('@/lib/actions/attempt-outcome')
    const error = new Error('usage write unavailable')
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-saved' })
    mockRecordUsage.mockRejectedValue(error)
    shouldRejectOutcomeWrite.mockImplementation((state) => state === 'finalized')
    dropJournal = true
    const fn = await load()
    const submitted = event({ notifyUserId: 'user-7' })
    const cache = new Map<string, unknown>()

    let workerError: unknown
    for (let invocation = 0; invocation < 3; invocation++) {
      await fn.handler({ event: submitted, step: makeReplayStep(cache) }).catch((err) => { workerError = err })
      expect(workerError).toMatchObject({ name: 'AggregateError' })
    }
    expect(mockGraphInvoke).toHaveBeenCalledOnce()
    expect(mockRecordUsage).toHaveBeenCalledTimes(3)
    expect(mockRecordPipelineEvent).toHaveBeenCalledWith(expect.objectContaining({
      step: 'generate_estimate', status: 'started', requestId: 'req-1', estimateId: 'est-saved',
      metadata: expect.objectContaining({ persistedResult: true }),
    }))
    expect(await getAttemptOutcome('att-1', 'req-1', 'project-1')).toMatchObject({ state: 'pending', dispatched: true })

    const replay = makeReplayStep(cache)
    const run = replay.run
    replay.run = async (id, fn) => {
      if (id === 'record-usage') throw new StepError(id, serializeError(error))
      return run.call(replay, id, fn)
    }
    await fn.handler({ event: submitted, step: replay }).catch((err) => { workerError = err })
    expect(workerError).toMatchObject({ name: 'AggregateError' })
    const envelope = JSON.parse(JSON.stringify(serializeError(workerError)))
    // This SDK build exports the runtime deserializer without a matching declaration.
    const { deserializeError } = await import('../../../node_modules/inngest/helpers/errors.js') as unknown as {
      deserializeError: (subject: Partial<ReturnType<typeof serializeError>>) => Error
    }
    const restored = deserializeError(envelope)
    expect(envelope).toMatchObject({ name: 'AggregateError', cause: { name: 'RangeError', message: 'xtimator-finalized-capture-result-v1' } })
    expect(restored.name).toBe('Error')
    await fn.opts.onFailure({ event: { data: { event: submitted, error: envelope } }, error: restored })
    expect(mockRecordPipelineEvent).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'req-1', status: 'failed', errorCode: 'post_persist_failed', errorMessage: error.message,
    }))
    expect(mockNotifyOps).toHaveBeenCalledOnce()
    expect(mockNotify).not.toHaveBeenCalled()
    expect(mockSendEstimatePush).not.toHaveBeenCalled()
    expect(await getAttemptOutcome('att-1', 'req-1', 'project-1')).toMatchObject({ state: 'completed', estimateId: 'est-saved' })
    expect(await getAttemptOutcome('att-1', 'req-2', 'project-1')).toMatchObject({ state: 'pending' })
  })

  it('retries the completed write without repeating the graph, usage or debit', async () => {
    const { getAttemptOutcome } = await import('@/lib/actions/attempt-outcome')
    dropJournal = true
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-saved' })
    let rejectCompletion = true
    shouldRejectOutcomeWrite.mockImplementation((state) => state === 'completed' && rejectCompletion)
    const fn = await load()
    const cache = new Map<string, unknown>()

    await expect(fn.handler({ event: event(), step: makeReplayStep(cache) })).rejects.toMatchObject({ name: 'AggregateError' })
    expect(await getAttemptOutcome('att-1', 'req-1', 'project-1')).toMatchObject({ state: 'pending', dispatched: true })
    rejectCompletion = false
    await fn.handler({ event: event(), step: makeReplayStep(cache) })

    expect(mockGraphInvoke).toHaveBeenCalledOnce()
    expect(mockRecordUsage).toHaveBeenCalledOnce()
    expect(mockRecordCreditDebit).toHaveBeenCalledOnce()
    expect(await getAttemptOutcome('att-1', 'req-1', 'project-1')).toEqual({ state: 'completed', estimateId: 'est-saved' })
  })

  it('rejects an ordinary error whose message resembles an outcome descriptor', async () => {
    const { getAttemptOutcome } = await import('@/lib/actions/attempt-outcome')
    savedEstimates.set('est-saved', {
      id: 'est-saved', company_id: 'company-1', project_id: 'project-1', is_current: true, generation_staged: false,
      ai_meta: { captureAttemptId: 'att-1', generationRequestId: 'req-1' },
    })
    const submitted = event()
    const error = new Error(JSON.stringify({ ...submitted.data, estimateId: 'est-saved' }))
    const fn = await load()
    await fn.opts.onFailure({ event: { data: { event: submitted, error: serializeError(error) } }, error })

    expect(shouldRejectOutcomeWrite).not.toHaveBeenCalled()
    expect(await getAttemptOutcome('att-1', 'req-1', 'project-1')).toMatchObject({ state: 'failed', retrySameRequest: true })
  })

  it('preserves retryable worker failure when generation never persisted a result', async () => {
    const { getAttemptOutcome } = await import('@/lib/actions/attempt-outcome')
    const error = new Error('generation unavailable')
    mockGraphInvoke.mockRejectedValueOnce(error)
    const fn = await load()
    const submitted = event({ notifyUserId: 'user-7' })

    await expect(fn.handler({ event: submitted, step: makeReplayStep(new Map()) })).rejects.toThrow(error)
    await fn.opts.onFailure({ event: { data: { event: submitted } }, error })

    expect(mockRecordUsage).not.toHaveBeenCalled()
    expect(mockSendEstimatePush).toHaveBeenCalledWith(expect.objectContaining({ kind: 'failed' }))
    expect(await getAttemptOutcome('att-1', 'req-1')).toEqual({
      state: 'failed', step: 'generate_estimate', reason: error.message,
    })
  })
})
