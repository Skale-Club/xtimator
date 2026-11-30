import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 260707-lyq (P4 Wave 1): getAttemptOutcome rule coverage.
 *
 * Mocking follows tests/unit/actions/recording-early-return-events.test.ts's
 * conventions (table-switch supabase/service-client mocks; module-level
 * vi.mock for every cross-layer import). getAttemptOutcome additionally reads
 * via requireServiceClient (company-scoped pipeline_events + estimates), so
 * that module is mocked here too.
 */

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(),
}))

vi.mock('@/lib/queries/active-company', () => ({
  getActiveCompanyId: vi.fn(),
}))

vi.mock('@/lib/supabase/service', () => ({
  requireServiceClient: vi.fn(),
}))

// transcribeRecording's dependencies (dispatchNonce event-id format section below).
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/observability/pipeline-events', () => ({
  recordPipelineEvent: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/inngest/job-ownership', () => ({
  recordJobOwnership: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/inngest/client', () => ({
  inngest: { send: vi.fn() },
}))

import { getAttemptOutcome } from '@/lib/actions/attempt-outcome'
import { transcribeRecording } from '@/lib/actions/recording'
import { createClient } from '@/lib/supabase/server'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { requireServiceClient } from '@/lib/supabase/service'
import { inngest } from '@/lib/inngest/client'

const mockCreateClient = vi.mocked(createClient)
const mockGetActiveCompanyId = vi.mocked(getActiveCompanyId)
const mockRequireServiceClient = vi.mocked(requireServiceClient)
const mockInngestSend = vi.mocked(inngest.send)

interface JournalRowFixture {
  step: string
  status: string
  error_code: string | null
  error_message: string | null
  estimate_id: string | null
  company_id: string | null
  // QUICK-psh-02: needed by the needs_details enrichment (fetches
  // projects.needs_details by project_id). Optional — omitted fixtures
  // exercise the "no projectId available" early-return path.
  project_id?: string | null
  // 260806: the generate-phase reconstruction reads both; created_at anchors
  // the per-phase clock, metadata.phase names the phase.
  created_at?: string
  metadata?: Record<string, unknown> | null
}

function makeAuthedSupabase() {
  return {
    auth: {
      getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'user-1' } } }),
    },
  }
}

/** service-role client stub for the pipeline_events + estimates + projects table-switch. */
function makeServiceClientMock(opts: {
  rows: JournalRowFixture[]
  estimateExists?: boolean
  estimateFilters?: Map<string, unknown>
  // QUICK-psh-02: projects.needs_details row content for the enrichment read.
  // `undefined` (default) means "not asserted" (the projects branch still
  // resolves { data: null } so an unrelated test path never throws).
  projectNeedsDetails?: { reason: string; questions: string[]; attempt_id: string; request_id?: string; created_at: string } | null
}) {
  const { rows, estimateExists = false, projectNeedsDetails = null, estimateFilters = new Map() } = opts
  return {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === 'pipeline_events') {
        let selected = rows
        const query = {
          eq: vi.fn((key: string, value: string) => {
            if (key === 'company_id') selected = selected.filter((row) => row.company_id === value)
            if (key === 'project_id') selected = selected.filter((row) => row.project_id === value)
            return query
          }),
          order: vi.fn(async () => ({ data: selected })),
        }
        return { select: vi.fn().mockReturnValue(query) }
      }
      if (table === 'estimates') {
        const query = {
          eq: vi.fn((key: string, value: unknown) => {
            estimateFilters.set(key, value)
            return query
          }),
          maybeSingle: vi.fn(async () => ({ data: estimateExists ? { id: estimateFilters.get('id') } : null })),
        }
        return { select: vi.fn().mockReturnValue(query) }
      }
      if (table === 'projects') {
        const query = {
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: { needs_details: projectNeedsDetails } }),
        }
        return {
          select: vi.fn().mockReturnValue(query),
        }
      }
      return {}
    }),
  }
}

describe('getAttemptOutcome — journal rule precedence (260707-lyq)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateClient.mockResolvedValue(makeAuthedSupabase() as never)
    mockGetActiveCompanyId.mockResolvedValue('company-1')
  })

  it('completed: a generate_estimate/succeeded event whose estimate row still exists → completed', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'transcribe',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-1',
          },
          {
            step: 'generate_estimate',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: 'est-1',
            company_id: 'company-1',
          },
        ],
        estimateExists: true,
      }) as never
    )

    const result = await getAttemptOutcome('attempt-completed')

    expect(result).toEqual({ state: 'completed', estimateId: 'est-1' })
  })

  it('needs_details: succeeded event whose estimate row no longer exists → needs_details (8a0c13e8 production case — the deleted-ghost-estimate race)', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'generate_estimate',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: 'est-deleted-by-autorefine',
            company_id: 'company-1',
          },
        ],
        estimateExists: false,
      }) as never
    )

    const result = await getAttemptOutcome('attempt-8a0c13e8')

    expect(result).toEqual({ state: 'needs_details' })
  })

  it('needs_details enrichment (QUICK-psh-02): matching attempt_id → reason + questions included', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'generate_estimate',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-1',
            project_id: 'project-1',
          },
        ],
        projectNeedsDetails: {
          reason: 'missing_specifics',
          questions: ['How many square feet?', 'What material?'],
          attempt_id: 'attempt-match',
          created_at: '2026-07-07T00:00:00Z',
        },
      }) as never
    )

    const result = await getAttemptOutcome('attempt-match')

    expect(result).toEqual({
      state: 'needs_details',
      reason: 'missing_specifics',
      questions: ['How many square feet?', 'What material?'],
    })
  })

  it('needs_details enrichment (QUICK-psh-02): stale attempt_id (belongs to a prior attempt) → bare needs_details', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'generate_estimate',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-1',
            project_id: 'project-1',
          },
        ],
        projectNeedsDetails: {
          reason: 'too_short',
          questions: ['stale question'],
          attempt_id: 'attempt-OLD',
          created_at: '2026-07-01T00:00:00Z',
        },
      }) as never
    )

    const result = await getAttemptOutcome('attempt-new')

    expect(result).toEqual({ state: 'needs_details' })
  })

  it('needs_details enrichment (QUICK-psh-02): absent needs_details column data → bare needs_details (tolerated)', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'generate_estimate',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-1',
            project_id: 'project-1',
          },
        ],
        projectNeedsDetails: null,
      }) as never
    )

    const result = await getAttemptOutcome('attempt-noenrich')

    expect(result).toEqual({ state: 'needs_details' })
  })

  it('failed: a real failed event (errorCode dispatch_failed) surfaces its step + reason', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'transcribe',
            status: 'started',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-1',
          },
          {
            step: 'transcribe',
            status: 'failed',
            error_code: 'dispatch_failed',
            error_message: 'Inngest unavailable',
            estimate_id: null,
            company_id: 'company-1',
          },
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-failed')

    expect(result).toEqual({
      state: 'failed',
      step: 'transcribe',
      reason: 'Inngest unavailable',
    })
  })

  const baseRow = {
    company_id: 'company-1', project_id: 'project-1', estimate_id: null,
    error_code: null, error_message: null,
  }

  it('follows a legacy Retry that started after the original failure', async () => {
    mockRequireServiceClient.mockReturnValue(makeServiceClientMock({ rows: [
      { ...baseRow, step: 'transcribe', status: 'failed', error_code: 'provider_unavailable',
        error_message: 'Previous outage', created_at: '2026-11-30T13:00:00Z' },
      { ...baseRow, step: 'transcribe', status: 'started', created_at: '2026-11-30T13:01:00Z' },
    ] }) as never)

    expect(await getAttemptOutcome('attempt-1')).toMatchObject({
      state: 'pending', lastStep: 'transcribe', activeStepStartedAt: '2026-11-30T13:01:00Z',
    })
  })

  it('follows the latest request even if an earlier request journals a late success', async () => {
    const rows: JournalRowFixture[] = [
      { ...baseRow, step: 'transcribe', status: 'started', metadata: { requestId: 'original' } },
      { ...baseRow, step: 'transcribe', status: 'failed', metadata: { requestId: 'original' } },
      { ...baseRow, step: 'transcribe', status: 'started', metadata: { requestId: 'retry' } },
      { ...baseRow, step: 'generate_estimate', status: 'succeeded', estimate_id: 'old-estimate',
        metadata: { requestId: 'original' } },
    ]
    const estimateFilters = new Map()
    mockRequireServiceClient.mockReturnValue(makeServiceClientMock({ rows, estimateExists: true, estimateFilters }) as never)

    expect(await getAttemptOutcome('attempt-1', 'retry')).toMatchObject({ state: 'pending', lastStep: 'transcribe' })
    expect(await getAttemptOutcome('attempt-1')).toMatchObject({ state: 'pending', lastStep: 'transcribe' })
    expect(await getAttemptOutcome('attempt-1', 'not-started')).toMatchObject({ state: 'pending', lastStep: null })
    expect(estimateFilters.get('ai_meta->>captureAttemptId')).toBe('attempt-1')
    expect(estimateFilters.get('ai_meta->>generationRequestId')).toBe('retry')
    expect(estimateFilters.get('project_id')).toBe('project-1')
    expect(estimateFilters.has('id')).toBe(false)
    estimateFilters.clear()

    rows.push({ ...baseRow, step: 'generate_estimate', status: 'succeeded', estimate_id: 'new-estimate',
      metadata: { requestId: 'retry' } })
    expect(await getAttemptOutcome('attempt-1', 'retry')).toEqual({ state: 'completed', estimateId: 'new-estimate' })
    expect(Object.fromEntries(estimateFilters)).toEqual({
      id: 'new-estimate', company_id: 'company-1', project_id: 'project-1', is_current: true,
    })
  })

  it('isolates foreign results even when another company used the same attempt and request IDs', async () => {
    mockRequireServiceClient.mockReturnValue(makeServiceClientMock({ rows: [
      { ...baseRow, step: 'transcribe', status: 'started', metadata: { requestId: 'same-id' } },
      { ...baseRow, company_id: 'company-2', step: 'generate_estimate', status: 'succeeded',
        estimate_id: 'foreign-estimate', metadata: { requestId: 'same-id' } },
    ], estimateExists: true }) as never)

    expect(await getAttemptOutcome('attempt-1', 'same-id')).toMatchObject({ state: 'pending', lastStep: 'transcribe' })
  })

  it('isolates journal and estimate reads when the same IDs are used on two projects', async () => {
    const rows = [
      { ...baseRow, step: 'transcribe', status: 'started', metadata: { requestId: 'same-id' } },
      { ...baseRow, project_id: 'project-2', step: 'generate_estimate', status: 'succeeded',
        estimate_id: 'wrong-project-estimate', metadata: { requestId: 'same-id' } },
    ]
    const estimateFilters = new Map()
    mockRequireServiceClient.mockReturnValue(makeServiceClientMock({ rows, estimateExists: true, estimateFilters }) as never)

    expect(await getAttemptOutcome('attempt-1', 'same-id', 'project-1')).toMatchObject({ state: 'pending' })
    expect(estimateFilters.get('project_id')).toBe('project-1')
    expect(estimateFilters.has('id')).toBe(false)
  })

  it('only returns needs-details questions written for the current request in a shared attempt', async () => {
    const rows = [{ ...baseRow, step: 'generate_estimate', status: 'succeeded', metadata: { requestId: 'retry' } }]
    const needsDetails = {
      reason: 'missing_specifics', questions: ['How many square feet?'],
      attempt_id: 'attempt-1', request_id: 'original', created_at: '2026-11-30T13:01:00Z',
    }
    mockRequireServiceClient.mockReturnValue(makeServiceClientMock({ rows, projectNeedsDetails: needsDetails }) as never)
    expect(await getAttemptOutcome('attempt-1', 'retry')).toEqual({ state: 'needs_details' })

    needsDetails.request_id = 'retry'
    expect(await getAttemptOutcome('attempt-1', 'retry')).toEqual({
      state: 'needs_details', reason: 'missing_specifics', questions: ['How many square feet?'],
    })
  })

  it('preserves credit pauses after retry and ignores a watchdog row after newer progress', async () => {
    const stalledSince = '2026-11-30T13:00:00Z'
    const rows: JournalRowFixture[] = [
      { ...baseRow, step: 'transcribe', status: 'failed', metadata: { requestId: 'original' } },
      { ...baseRow, step: 'generate_estimate', status: 'started', created_at: stalledSince,
        metadata: { requestId: 'retry' } },
      { ...baseRow, step: 'generate_estimate', status: 'failed', error_code: 'watchdog_timeout',
        created_at: '2026-11-30T13:15:00Z', metadata: { requestId: 'retry', stalledSince } },
    ]
    mockRequireServiceClient.mockReturnValue(makeServiceClientMock({ rows }) as never)
    expect(await getAttemptOutcome('attempt-1', 'retry')).toMatchObject({ state: 'failed', retrySameRequest: true })

    rows.push({ ...baseRow, step: 'generate_estimate', status: 'started', error_code: 'awaiting_credits',
      created_at: '2026-11-30T13:16:00Z', metadata: { requestId: 'retry', next: 'analyze' } })
    rows.push({ ...baseRow, step: 'transcribe', status: 'succeeded',
      created_at: '2026-11-30T13:17:00Z', metadata: { requestId: 'retry' } })
    expect(await getAttemptOutcome('attempt-1', 'retry')).toMatchObject({
      state: 'paused', next: 'analyze', completedSteps: ['transcribe'],
    })
  })

  it('client_reported failed rows are IGNORED — a later real success wins (4a26ffb7 case: false client report + later success)', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'generate_estimate',
            status: 'failed',
            error_code: 'client_reported',
            error_message: 'user tapped "it failed"',
            estimate_id: null,
            company_id: 'company-1',
          },
          {
            step: 'generate_estimate',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: 'est-2',
            company_id: 'company-1',
          },
        ],
        estimateExists: true,
      }) as never
    )

    const result = await getAttemptOutcome('attempt-4a26ffb7')

    expect(result).toEqual({ state: 'completed', estimateId: 'est-2' })
  })

  it('pending: only started/succeeded intermediate rows → pending with lastStep/lastStatus', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'save_recording',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-1',
          },
          {
            step: 'transcribe',
            status: 'started',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-1',
          },
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-pending')

    expect(result).toEqual({
      state: 'pending',
      lastStep: 'transcribe',
      lastStatus: 'started',
      // 260707-o7a: pending now carries progress-bar payload — save_recording
      // succeeded → completed; transcribe started with no created_at in the
      // mock rows → activeStepStartedAt null (260806: the lookup now coalesces
      // a missing timestamp to null, matching the declared `string | null`
      // return type; it used to leak the row's raw undefined).
      completedSteps: ['save_recording'],
      activeStepStartedAt: null,
      // 260927: checklist payload. The mock rows carry no created_at, so the
      // timings are null rather than a leaked undefined.
      stepTimings: [
        { step: 'save_recording', startedAt: null, finishedAt: null },
        { step: 'transcribe', startedAt: null, finishedAt: null },
      ],
      phaseVisits: [],
      lastEventAt: null,
    })
  })

  it('returns no progress for an attempt belonging to a different company', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          {
            step: 'transcribe',
            status: 'succeeded',
            error_code: null,
            error_message: null,
            estimate_id: null,
            company_id: 'company-OTHER',
          },
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-cross-tenant')

    expect(result).toMatchObject({ state: 'pending', lastStep: null, lastEventAt: null })
  })

  it('unauthorized: unauthenticated caller → unauthorized', async () => {
    mockCreateClient.mockResolvedValue({
      auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: null } }) },
    } as never)

    const result = await getAttemptOutcome('attempt-unauth')

    expect(result).toEqual({ state: 'unauthorized' })
  })

  it('never throws: a read failure degrades to pending instead of propagating', async () => {
    mockRequireServiceClient.mockImplementation(() => {
      throw new Error('service client unavailable')
    })

    const result = await getAttemptOutcome('attempt-boom')

    expect(result).toEqual({
      state: 'pending',
      lastStep: null,
      lastStatus: null,
      // 260707-o7a: degraded pending carries the empty progress payload.
      completedSteps: [],
      activeStepStartedAt: null,
      stepTimings: [],
      phaseVisits: [],
      lastEventAt: null,
    })
  })
})

/**
 * 260806: generate_estimate sub-phase reconstruction.
 *
 * The generate step owns ~90% of a capture's wall clock and used to surface as
 * one static label. Phase rows (generate_estimate/started carrying
 * metadata.phase) let the overlay narrate the real work; these tests pin the
 * three properties the narration depends on being honest.
 */
describe('getAttemptOutcome: generate sub-phase narration (260806)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateClient.mockResolvedValue(makeAuthedSupabase() as never)
    mockGetActiveCompanyId.mockResolvedValue('company-1')
  })

  const base = {
    error_code: null,
    error_message: null,
    estimate_id: null,
    company_id: 'company-1',
  }

  function phaseRow(phase: string, at: string, extra: Record<string, unknown> = {}) {
    return {
      ...base,
      step: 'generate_estimate',
      status: 'started',
      created_at: at,
      metadata: { phase, ...extra },
    }
  }

  it('reports the LATEST phase as the live phase and carries its detail counts', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          { ...base, step: 'transcribe', status: 'succeeded', created_at: '2026-08-06T21:48:25Z' },
          { ...base, step: 'generate_estimate', status: 'started', created_at: '2026-08-06T21:48:26Z' },
          phaseRow('context', '2026-08-06T21:48:27Z'),
          phaseRow('drafting', '2026-08-06T21:48:29Z', { inputCount: 3 }),
          phaseRow('pricing', '2026-08-06T21:49:10Z', { candidates: 38, researched: 12 }),
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-phases')

    expect(result).toMatchObject({
      state: 'pending',
      generatePhase: {
        phase: 'pricing',
        furthestPhase: 'pricing',
        startedAt: '2026-08-06T21:49:10Z',
        detail: { candidates: 38, researched: 12 },
      },
    })
  })

  it('returns every phase visit, step timings and the heartbeat for the checklist (260927)', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          { ...base, step: 'transcribe', status: 'started', created_at: '2026-08-06T21:48:15Z' },
          { ...base, step: 'transcribe', status: 'succeeded', created_at: '2026-08-06T21:48:25Z' },
          { ...base, step: 'generate_estimate', status: 'started', created_at: '2026-08-06T21:48:26Z' },
          phaseRow('context', '2026-08-06T21:48:27Z'),
          phaseRow('drafting', '2026-08-06T21:48:29Z', { sectionsDrafted: 2 }),
          phaseRow('drafting', '2026-08-06T21:48:50Z', { sectionsDrafted: 4 }),
          phaseRow('pricing', '2026-08-06T21:49:10Z', { candidates: 38 }),
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-checklist')

    expect(result).toMatchObject({
      state: 'pending',
      stepTimings: [
        { step: 'transcribe', startedAt: '2026-08-06T21:48:15Z', finishedAt: '2026-08-06T21:48:25Z' },
        { step: 'generate_estimate', startedAt: '2026-08-06T21:48:26Z', finishedAt: null },
      ],
      phaseVisits: [
        { phase: 'context', startedAt: '2026-08-06T21:48:27Z', detail: {} },
        // Repeated drafting reports collapse into one visit, latest count wins.
        { phase: 'drafting', startedAt: '2026-08-06T21:48:29Z', detail: { sectionsDrafted: 4 } },
        { phase: 'pricing', startedAt: '2026-08-06T21:49:10Z', detail: { candidates: 38 } },
      ],
      lastEventAt: '2026-08-06T21:49:10Z',
    })
  })

  it('never rewinds furthestPhase when the auto-refine loop re-enters drafting', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          { ...base, step: 'generate_estimate', status: 'started', created_at: '2026-08-06T21:48:26Z' },
          phaseRow('drafting', '2026-08-06T21:48:29Z'),
          phaseRow('reviewing', '2026-08-06T21:49:40Z'),
          phaseRow('refining', '2026-08-06T21:49:45Z', { round: 1 }),
          // Second pass: the same early phases run again.
          phaseRow('drafting', '2026-08-06T21:49:47Z'),
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-refine')

    // Label follows the live phase; the bar follows the furthest phase, so a
    // legitimate second pass can never make the progress bar walk backwards.
    expect(result).toMatchObject({
      generatePhase: { phase: 'drafting', furthestPhase: 'refining' },
    })
  })

  it('anchors activeStepStartedAt to the FIRST started row of the step, not the latest', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          { ...base, step: 'generate_estimate', status: 'started', created_at: '2026-08-06T21:48:26Z' },
          // Inngest replays + phase rows both append more `started` rows; the
          // step's elapsed clock must keep measuring from the first one.
          { ...base, step: 'generate_estimate', status: 'started', created_at: '2026-08-06T21:50:00Z' },
          phaseRow('pricing', '2026-08-06T21:51:00Z'),
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-elapsed')

    expect(result).toMatchObject({ activeStepStartedAt: '2026-08-06T21:48:26Z' })
  })

  it('omits generatePhase entirely for an attempt with no phase rows (older server build)', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          { ...base, step: 'generate_estimate', status: 'started', created_at: '2026-08-06T21:48:26Z' },
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-legacy')

    expect(result).not.toHaveProperty('generatePhase')
  })

  it('ignores an unrecognized metadata.phase rather than narrating garbage', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          { ...base, step: 'generate_estimate', status: 'started', created_at: '2026-08-06T21:48:26Z' },
          phaseRow('drafting', '2026-08-06T21:48:29Z'),
          phaseRow('teleporting', '2026-08-06T21:48:35Z'),
        ],
      }) as never
    )

    const result = await getAttemptOutcome('attempt-garbage')

    expect(result).toMatchObject({ generatePhase: { phase: 'drafting', furthestPhase: 'drafting' } })
  })
})

// 260707-lyq (P4): transcribeRecording's dispatchNonce → event-id format contract.
// Cheap with the existing recording-early-return-events.test.ts-style mocks
// (no new modules beyond what's already mocked above for getAttemptOutcome).
function makeTranscribeSupabaseMock() {
  return {
    auth: {
      getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'user-1' } } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === 'recordings') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: {
                  storage_path: 'company-1/project-1/rec.webm',
                  company_id: 'company-1',
                  project_id: 'project-1',
                },
              }),
            }),
          }),
        }
      }
      return {}
    }),
  }
}

describe('transcribeRecording — dispatchNonce event-id format (260707-lyq)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetActiveCompanyId.mockResolvedValue('company-1')
  })

  it('keeps the legacy `transcribe-{recordingId}` event id when no dispatchNonce is given', async () => {
    mockCreateClient.mockResolvedValue(makeTranscribeSupabaseMock() as never)
    mockInngestSend.mockResolvedValue({ ids: ['job-1'] } as never)

    await transcribeRecording('rec-1', 'attempt-1')

    expect(mockInngestSend).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'transcribe-rec-1' })
    )
  })

  it('folds dispatchNonce into the event id as `-r${nonce}` on a real Retry', async () => {
    mockCreateClient.mockResolvedValue(makeTranscribeSupabaseMock() as never)
    mockInngestSend.mockResolvedValue({ ids: ['job-2'] } as never)

    await transcribeRecording('rec-1', 'attempt-1', { dispatchNonce: 2 })

    expect(mockInngestSend).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'transcribe-rec-1-r2',
        data: expect.objectContaining({ dispatchNonce: 2 }),
      })
    )
  })
})

// Credits plan 2026-11-20: a capture paused for credits between steps.
describe('getAttemptOutcome — paused for credits', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateClient.mockResolvedValue(makeAuthedSupabase() as never)
    mockGetActiveCompanyId.mockResolvedValue('company-1')
  })

  const row = (r: Partial<JournalRowFixture>): JournalRowFixture => ({
    step: 'generate_estimate',
    status: 'started',
    error_code: null,
    error_message: null,
    estimate_id: null,
    company_id: 'company-1',
    ...r,
  })
  const EXPIRES = '2026-11-27T12:00:00.000Z'

  it('the latest row is the pause → paused, with the next step, expiry and what is already saved', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          row({ step: 'transcribe', status: 'started' }),
          row({ step: 'transcribe', status: 'succeeded' }),
          row({ step: 'generate_estimate', status: 'started' }),
          row({ error_code: 'awaiting_credits', metadata: { paused: true, next: 'analyze', expiresAt: EXPIRES } }),
        ],
      }) as never
    )
    expect(await getAttemptOutcome('attempt-paused')).toEqual({
      state: 'paused',
      next: 'analyze',
      expiresAt: EXPIRES,
      completedSteps: ['transcribe'],
    })
  })

  it('a resume row after the pause → back to pending (the run is working again)', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          row({ error_code: 'awaiting_credits', metadata: { next: 'generate_estimate', expiresAt: EXPIRES } }),
          row({ metadata: { resumed: true, next: 'generate_estimate' } }),
        ],
      }) as never
    )
    expect((await getAttemptOutcome('attempt-resumed')).state).toBe('pending')
  })

  it('a paused-then-resumed run that finished → completed', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        estimateExists: true,
        rows: [
          row({ error_code: 'awaiting_credits', metadata: { next: 'generate_estimate', expiresAt: EXPIRES } }),
          row({ metadata: { resumed: true } }),
          row({ status: 'succeeded', estimate_id: 'existing-estimate' }),
        ],
      }) as never
    )
    expect(await getAttemptOutcome('attempt-done')).toEqual({ state: 'completed', estimateId: 'existing-estimate' })
  })

  it('an expired pause → failed with the billing way out (creditBlocked)', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({
        rows: [
          row({ error_code: 'awaiting_credits', metadata: { next: 'generate_estimate', expiresAt: EXPIRES } }),
          row({ status: 'failed', error_code: 'credit_pause_expired', error_message: 'The pause for credits expired' }),
        ],
      }) as never
    )
    expect(await getAttemptOutcome('attempt-expired')).toEqual({
      state: 'failed',
      step: 'generate_estimate',
      reason: 'The pause for credits expired',
      creditBlocked: true,
    })
  })

  it('a pause row without metadata still reads as paused before generating', async () => {
    mockRequireServiceClient.mockReturnValue(
      makeServiceClientMock({ rows: [row({ error_code: 'awaiting_credits', metadata: null })] }) as never
    )
    expect(await getAttemptOutcome('attempt-bare')).toEqual({
      state: 'paused',
      next: 'generate_estimate',
      expiresAt: null,
      completedSteps: [],
    })
  })
})
