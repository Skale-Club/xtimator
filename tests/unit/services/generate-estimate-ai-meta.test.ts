import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { EstimateOutput } from '@/lib/ai/types'
import { makeServiceMock } from './generate-harness'

// SEED-057 Phase A persistence: assumptions / exclusions / open questions land
// in estimates.ai_meta and per-line confidence / basis / optional on the item
// rows, and a deploy that lands BEFORE the migration keeps generating (the
// insert is retried without the new columns).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const generateEstimateMock = vi.fn()

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => null,
  requireServiceClient: vi.fn(),
}))
vi.mock('@/lib/queries/recording', () => ({ getProjectRecordings: vi.fn() }))
vi.mock('@/lib/queries/photo', () => ({ getProjectPhotos: vi.fn() }))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}))
vi.mock('@/lib/ai', () => ({ getAIProvider: vi.fn() }))
vi.mock('@/lib/ai/provider-with-fallback', () => ({ getAIProviderWithFallback: vi.fn() }))
vi.mock('@/lib/estimate/public-url', () => ({ generatePublicSlugToken: vi.fn().mockReturnValue('tok') }))
vi.mock('@/lib/estimate/price-research/provider', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/estimate/price-research/provider')>(),
  getPriceResearchProviderChain: async () => [],
}))

import { generateEstimateForProject } from '@/lib/services/generate-estimate'
import { requireServiceClient } from '@/lib/supabase/service'
import { getProjectRecordings } from '@/lib/queries/recording'
import { getProjectPhotos } from '@/lib/queries/photo'
import { getAIProviderWithFallback } from '@/lib/ai/provider-with-fallback'
import { runWithPipelineRequest } from '@/lib/observability/pipeline-request'

const RICH: EstimateOutput = {
  suggested_project_name: 'Living Room Repaint',
  suggested_client_name: null,
  summary: 'Repaint of one living room.',
  assumptions: ['Assumes standard 8 ft ceilings'],
  exclusions: ['Furniture moving'],
  open_questions: [{ question: 'Is the ceiling included?', impact: 'high' }],
  scope_confidence: 'medium',
  sections: [
    {
      title: 'Painting',
      items: [
        {
          description: 'Paint walls, two coats',
          quantity: 400,
          unit: 'sq ft',
          unit_price: 1.5,
          price_source: 'ai_estimate',
          confidence: 'high',
          basis: '12 x 14 ft room stated in the audio',
        },
        { description: 'Protect floors', quantity: 1, unit: 'job', unit_price: 60, price_source: 'ai_estimate' },
      ],
    },
  ],
}

const LEGACY: EstimateOutput = {
  suggested_project_name: 'Living Room Repaint',
  suggested_client_name: null,
  summary: 'Repaint of one living room.',
  sections: [
    { title: 'Painting', items: [{ description: 'Paint walls', quantity: 1, unit_price: 500, price_source: 'ai_estimate' }] },
  ],
}

function setup(output: EstimateOutput) {
  generateEstimateMock.mockResolvedValue(output)
  vi.mocked(getAIProviderWithFallback).mockResolvedValue({
    generateEstimate: generateEstimateMock,
    refineEstimate: vi.fn(),
  } as never)
  vi.mocked(getProjectRecordings).mockResolvedValue([{ id: 'r1', transcript: 'Repaint the living room.' } as never])
  vi.mocked(getProjectPhotos).mockResolvedValue([])
}

function pricingOnlyMeta(candidates: number) {
  return { v: 1, pricing: { research: { candidates, cacheHits: 0, providerUsable: 0, missed: candidates } } }
}

describe('generateEstimateForProject - ai_meta and per-line metadata (SEED-057 A)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('writes ai_meta on the estimate row and confidence/basis on the item rows', async () => {
    setup(RICH)
    const mock = makeServiceMock()
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    await generateEstimateForProject('company-1', 'project-1')

    expect(mock.estimateInserts).toHaveLength(1)
    expect(mock.estimateInserts[0].ai_meta).toMatchObject({
      v: 1,
      assumptions: ['Assumes standard 8 ft ceilings'],
      exclusions: ['Furniture moving'],
      open_questions: [{ question: 'Is the ceiling included?', impact: 'high' }],
      scope_confidence: 'medium',
    })
    const rows = mock.itemInserts[0]
    expect(rows[0]).toMatchObject({ confidence: 'high', basis: '12 x 14 ft room stated in the audio' })
    expect(rows[0].optional).toBe(false)
    expect(rows[1]).toMatchObject({ confidence: null, basis: null })
  })

  it('stores server-owned attribution without marking the initial version terminal', async () => {
    const output = {
      ...RICH,
      captureAttemptId: 'untrusted', generationRequestId: 'untrusted', generationResult: { state: 'completed' },
    }
    setup(output)
    const mock = makeServiceMock()
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    await runWithPipelineRequest('attempt-1', 'request-1', () => generateEstimateForProject('company-1', 'project-1', {
      costContext: { attemptId: 'attempt-1', companyId: 'company-1', projectId: 'project-1' },
    }))

    const meta = mock.estimateInserts[0].ai_meta
    expect(meta).toMatchObject({ captureAttemptId: 'attempt-1', generationRequestId: 'request-1' })
    expect(meta).not.toHaveProperty('generationResult')
  })

  it('every inserted item row has the same keys, even in a mixed batch (PostgREST unions keys and NULLs the rest)', async () => {
    setup({
      ...RICH,
      sections: [
        {
          title: 'Painting',
          items: [
            { description: 'A', quantity: 1, unit_price: 10, price_source: 'ai_estimate', optional: true, confidence: 'low', basis: 'b' },
            { description: 'B', quantity: 1, unit_price: 10, price_source: 'ai_estimate' },
            { description: 'C', quantity: 1, unit_price: 10, price_source: 'ai_estimate', confidence: 'high' },
          ],
        },
      ],
    })
    const mock = makeServiceMock()
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)
    await generateEstimateForProject('company-1', 'project-1')
    const rows = mock.itemInserts[0]
    const keySets = new Set(rows.map((r) => Object.keys(r).sort().join(',')))
    expect(keySets.size).toBe(1)
    expect(rows.map((r) => r.optional)).toEqual([true, false, false])
    expect(rows[1]).toMatchObject({ confidence: null, basis: null })
  })

  it('a legacy output keeps only pricing telemetry and non-null defaults on the item rows', async () => {
    setup(LEGACY)
    const mock = makeServiceMock()
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)
    await generateEstimateForProject('company-1', 'project-1')
    expect(mock.estimateInserts[0].ai_meta).toEqual(pricingOnlyMeta(1))
    expect(mock.itemInserts[0][0]).toMatchObject({ confidence: null, basis: null, optional: false })
  })

  it('retries the estimate insert without ai_meta when the column does not exist yet', async () => {
    setup(RICH)
    const mock = makeServiceMock({
      estimateInsertErrors: [{ code: 'PGRST204', message: "Could not find the 'ai_meta' column of 'estimates' in the schema cache" }],
    })
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    const result = await generateEstimateForProject('company-1', 'project-1')

    expect(result.estimateId).toBe('estimate-1')
    expect(mock.estimateInserts).toHaveLength(2)
    expect(mock.estimateInserts[0]).toHaveProperty('ai_meta')
    expect(mock.estimateInserts[1]).not.toHaveProperty('ai_meta')
  })

  it('retries the item insert without the new columns when they do not exist yet', async () => {
    setup(RICH)
    const mock = makeServiceMock({
      itemInsertErrors: [{ code: '42703', message: 'column "basis" of relation "estimate_items" does not exist' }],
    })
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    await generateEstimateForProject('company-1', 'project-1')

    expect(mock.itemInserts).toHaveLength(2)
    expect(mock.itemInserts[0][0]).toHaveProperty('basis')
    for (const row of mock.itemInserts[1]) {
      for (const key of ['confidence', 'basis', 'optional']) expect(row).not.toHaveProperty(key)
      expect(row).toHaveProperty('description')
    }
  })

  it('an unrelated insert error still fails the generation', async () => {
    setup(RICH)
    const mock = makeServiceMock({ estimateInsertErrors: [{ code: '23503', message: 'foreign key violation' }] })
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    await expect(generateEstimateForProject('company-1', 'project-1')).rejects.toThrow('Failed to save estimate')
    expect(mock.estimateInserts).toHaveLength(1)
  })
})

describe('generateEstimateForProject - structure verdict (SEED-057 D)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('returns the structure verdict and open questions, most impactful first', async () => {
    setup({
      ...RICH,
      open_questions: [
        { question: 'Low impact?', impact: 'low' },
        { question: 'High impact?', impact: 'high' },
        { question: 'Medium impact?', impact: 'medium' },
      ],
    })
    const mock = makeServiceMock()
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    const result = await generateEstimateForProject('company-1', 'project-1')

    expect(result.openQuestions).toEqual(['High impact?', 'Medium impact?', 'Low impact?'])
    expect(result.structure).toBeDefined()
    expect(['ok', 'review', 'refine']).toContain(result.structure!.band)
  })

  it('a poor draft persists its findings in ai_meta.quality and hands hints to the graph', async () => {
    setup({
      suggested_project_name: 'Big job',
      suggested_client_name: null,
      summary: '',
      sections: [
        {
          title: 'Other',
          items: [
            { description: 'Miscellaneous work', quantity: 1, unit_price: 2400, price_source: 'ai_estimate' },
            { description: 'Materials', quantity: 1, unit_price: 100, price_source: 'ai_estimate' },
          ],
        },
        { title: 'Walls', items: [] },
        { title: 'Ceilings', items: [] },
      ],
    })
    const mock = makeServiceMock()
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    const result = await generateEstimateForProject('company-1', 'project-1')

    expect(result.structure!.band).toBe('refine')
    expect(result.structure!.hints.length).toBeGreaterThan(2)
    const meta = mock.estimateInserts[0].ai_meta as { quality: { band: string; score: number; findings: string[] } }
    expect(meta.quality.band).toBe('refine')
    expect(meta.quality.score).toBeLessThan(50)
    expect(meta.quality.findings.length).toBeGreaterThan(2)
  })

  it('a good draft writes no quality block', async () => {
    setup({
      suggested_project_name: 'Bedroom',
      suggested_client_name: null,
      summary: 'Repaint the bedroom walls, ceiling and trim.',
      sections: [
        { title: 'Prep and protection', items: [{ description: 'Mask and protect floors', quantity: 1, unit: 'job', unit_price: 100, price_source: 'ai_estimate' }] },
        { title: 'Walls', items: [{ description: 'Paint walls', quantity: 300, unit: 'sq ft', unit_price: 2, price_source: 'ai_estimate' }, { description: 'Paint ceiling', quantity: 150, unit: 'sq ft', unit_price: 1.5, price_source: 'ai_estimate' }] },
        { title: 'Cleanup', items: [{ description: 'Cleanup and disposal', quantity: 1, unit: 'job', unit_price: 40, price_source: 'ai_estimate' }] },
      ],
    })
    const mock = makeServiceMock()
    vi.mocked(requireServiceClient).mockReturnValue(mock as never)

    const result = await generateEstimateForProject('company-1', 'project-1')

    expect(result.structure!.band).toBe('ok')
    expect(mock.estimateInserts[0].ai_meta).toEqual(pricingOnlyMeta(4))
  })
})
