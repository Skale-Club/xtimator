// @vitest-environment node
import { expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/queries/active-company', () => ({ getActiveCompanyId: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ requireServiceClient: vi.fn() }))

import { getAttemptOutcome } from '@/lib/actions/attempt-outcome'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { createClient } from '@/lib/supabase/server'
import { requireServiceClient } from '@/lib/supabase/service'

it('reproduces the real attempt action returning the old failure after Retry starts', async () => {
  vi.mocked(createClient).mockResolvedValue({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'user-1' } } }) },
  } as never)
  vi.mocked(getActiveCompanyId).mockResolvedValue('company-1')

  const common = { company_id: 'company-1', project_id: 'project-1', estimate_id: null, metadata: null }
  const rows = [
    { ...common, step: 'transcribe', status: 'failed', error_code: 'provider_unavailable',
      error_message: 'Synthetic previous outage', created_at: '2026-11-30T13:00:00Z' },
    { ...common, step: 'transcribe', status: 'started', error_code: null,
      error_message: null, created_at: '2026-11-30T13:01:00Z' },
  ]
  const order = vi.fn(async () => ({ data: rows }))
  const eq = vi.fn(() => ({ order }))
  const from = vi.fn(() => ({ select: () => ({ eq }) }))
  vi.mocked(requireServiceClient).mockReturnValue({ from } as never)

  // A passing assertion confirms the observed defect, not desired retry behavior.
  expect(await getAttemptOutcome('attempt-1')).toEqual({
    state: 'failed', step: 'transcribe', reason: 'Synthetic previous outage',
  })
  expect(from).toHaveBeenCalledWith('pipeline_events')
  expect(eq).toHaveBeenCalledWith('attempt_id', 'attempt-1')
  expect(order).toHaveBeenCalledWith('created_at', { ascending: true })
})
