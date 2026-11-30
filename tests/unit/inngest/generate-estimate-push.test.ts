import { describe, it, expect, vi, beforeEach } from 'vitest'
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
    invoke: (...args: unknown[]) => mockGraphInvoke(...args),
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


function makeSvc() {
  return {
    from: (table: string) => {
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
        const journal = () => mockRecordPipelineEvent.mock.calls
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
      if (table === 'estimates') {
        const filters = new Map<string, unknown>()
        const query = {
          eq: (key: string, value: unknown) => { filters.set(key, value); return query },
          maybeSingle: async () => ({ data:
            filters.get('id') === 'est-saved' && filters.get('company_id') === 'company-1' &&
            filters.get('project_id') === 'project-1' && filters.get('is_current') === true
              ? { id: 'est-saved' } : null,
          }),
        }
        return { select: () => query }
      }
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

  it('preserves the exact saved estimate when accounting exhausts retries', async () => {
    const { getAttemptOutcome } = await import('@/lib/actions/attempt-outcome')
    const error = new Error('usage write unavailable')
    mockGraphInvoke.mockResolvedValue({ estimateId: 'est-saved' })
    mockRecordUsage.mockRejectedValue(error)
    const fn = await load()
    const submitted = event({ notifyUserId: 'user-7' })
    const cache = new Map<string, unknown>()

    for (let invocation = 0; invocation < 3; invocation++) {
      await expect(fn.handler({ event: submitted, step: makeReplayStep(cache) })).rejects.toThrow(error)
    }
    expect(mockGraphInvoke).toHaveBeenCalledOnce()
    expect(mockRecordUsage).toHaveBeenCalledTimes(3)
    expect(mockRecordPipelineEvent).toHaveBeenCalledWith(expect.objectContaining({
      step: 'generate_estimate', status: 'started', requestId: 'req-1', estimateId: 'est-saved',
      metadata: expect.objectContaining({ persistedResult: true }),
    }))
    expect(await getAttemptOutcome('att-1', 'req-1')).toMatchObject({ state: 'pending' })

    await fn.opts.onFailure({ event: { data: { event: submitted } }, error })
    expect(mockRecordPipelineEvent).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'req-1', status: 'failed', errorCode: 'post_persist_failed', errorMessage: error.message,
    }))
    expect(mockNotifyOps).toHaveBeenCalledOnce()
    expect(mockNotify).not.toHaveBeenCalled()
    expect(mockSendEstimatePush).not.toHaveBeenCalled()
    expect(await getAttemptOutcome('att-1', 'req-1')).toMatchObject({ state: 'completed', estimateId: 'est-saved' })
    expect(await getAttemptOutcome('att-1', 'req-2')).toMatchObject({ state: 'pending' })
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
