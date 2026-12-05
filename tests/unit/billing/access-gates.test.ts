import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * SEED-055 Phase D - the server-side creation / edit gates.
 *
 * Runs the REAL access-state + access-guard against a fake company row, with the
 * action modules' own dependencies stubbed. For every gated entry point:
 *   - paywalled        -> refused with code 'paywalled' (create AND edit)
 *   - out_of_credits   -> create refused with 'out_of_credits', edit allowed
 *   - enforcement OFF  -> the gate is inert (the action proceeds past it)
 */

// ---- mutable fixtures -------------------------------------------------------
let enforcementEnabled = true
type CompanyRow = {
  tier: string
  credit_balance: number
  byok_enabled: boolean
  stripe_subscription_id: string | null
  stripe_subscription_status: string | null
}
const FREE_EMPTY: CompanyRow = {
  tier: 'free',
  credit_balance: 0,
  byok_enabled: false,
  stripe_subscription_id: null,
  stripe_subscription_status: null,
}
const PRO_EMPTY: CompanyRow = {
  tier: 'pro',
  credit_balance: 0,
  byok_enabled: false,
  stripe_subscription_id: 'sub_1',
  stripe_subscription_status: 'active',
}
let companyRow: CompanyRow = FREE_EMPTY
let companyReadFails = false // the companies read comes back with a database error
let manualEstimates = true

vi.mock('@/lib/billing/billing-config', () => ({
  getBillingConfig: async () => ({
    enforcementEnabled,
    estimatedCreditsByOp: { estimate: 1, photo_batch: 1, audio_minutes: 1, price_research: 1, chat: 1 },
  }),
}))
vi.mock('@/lib/billing/credit-ledger', () => ({
  grantSignupCredits: vi.fn().mockResolvedValue({ applied: false }),
  checkCredits: vi.fn().mockResolvedValue({ allowed: true, balance: 1, shortfall: 0 }),
}))
vi.mock('@/lib/supabase/service', () => ({
  requireServiceClient: () => ({
    rpc: async (name: string) => {
      if (name !== 'activate_estimate_version') throw new Error(`Unexpected RPC ${name}`)
      return { data: { estimate_id: 'blank-estimate', version: 1 }, error: null }
    },
    from: (table: string) =>
      table === 'platform_integrations'
        ? chain({
            data: { metadata: Object.fromEntries(['free', 'trial', 'pro', 'business'].map(
              (tier) => [tier, { manualEstimates }]
            )) },
            error: null,
          })
        : table === 'companies'
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => (companyReadFails ? { data: null, error: { message: 'boom' } } : { data: companyRow, error: null }) }) }) }
        : table === 'credit_lots'
          ? {
              // Non-subscribers spend signup/adjust lots only: one signup lot
              // that mirrors the fixture's cached balance.
              select: () => ({
                eq: () => ({
                  in: async () => ({
                    data: [{ source: 'signup', remaining: Math.max(0, companyRow?.credit_balance ?? 0), expires_at: null }],
                    error: null,
                  }),
                }),
              }),
            }
          : table === 'estimates'
            ? chain({ data: { id: 'blank-estimate' }, error: null })
            : table === 'estimate_sections'
              ? chain({ data: [{ id: 'blank-section' }], error: null })
              : table === 'estimate_items'
                ? chain({ error: null })
                : { select: () => ({ eq: async () => ({ count: 3, error: null }) }) },
  }),
  createServiceClient: () => null,
}))

// ---- action-module dependencies ---------------------------------------------
/** A chainable, awaitable stand-in for a supabase query builder. */
function chain(result: unknown, selectedId?: string): unknown {
  const p: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (res: (v: unknown) => unknown) => Promise.resolve(result).then(res)
      if (prop === 'select' && selectedId) {
        return (columns: string) => columns === 'id' ? chain({ data: { id: selectedId }, error: null }) : p
      }
      return () => p
    },
    apply: () => p,
  })
  return p
}
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'user-1', email: 'o@x.com' } } }) },
    rpc: async () => ({ data: null, error: { message: 'stub' } }),
    from: (table: string) =>
      table === 'companies'
        ? chain({ data: { id: 'co-1', currency_code: 'USD', default_tax_rate: 0 }, error: null })
        : chain({ data: null, error: null }, table === 'projects' ? 'p1' : undefined),
  }),
}))
vi.mock('@/lib/queries/active-company', () => ({
  getActiveCompanyId: async () => 'co-1',
  ACTIVE_COMPANY_COOKIE: 'x',
  ACTIVE_COMPANY_COOKIE_OPTIONS: {},
}))
vi.mock('@/lib/demo/guard', () => ({
  assertWritable: async () => null,
  assertCompanyWritable: async () => null,
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('@/lib/integrations/xphere/dispatch', () => ({ dispatchXphereSync: vi.fn() }))
vi.mock('@/lib/inngest/client', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/lib/inngest/job-ownership', () => ({ recordJobOwnership: vi.fn() }))

import { createBlankEstimate, saveEstimate } from '@/lib/actions/estimate'
import { createProjectAction, renameProjectAction, duplicateProjectAction } from '@/lib/actions/project'
import { createClientAction, updateClientAction, updateClientFieldsAction } from '@/lib/actions/client'
import { createFolder } from '@/lib/actions/price-book'
import { createEstimate } from '@/lib/agent-tools/create-estimate'
import { createProject as createAgentProject } from '@/lib/agent-tools/create-project'

const clientForm = { name: 'Acme' } as never
const estimatePayload = {
  id: 'e1',
  summary: null,
  notes: null,
  timeline: null,
  payment_terms: null,
  warranty_terms: null,
  discount_type: null,
  discount_value: 0,
  tax_rate: 0,
  sections: [],
  estimate_date: null,
  estimate_number: null,
} as never

beforeEach(() => {
  enforcementEnabled = true
  companyRow = FREE_EMPTY
  companyReadFails = false
  manualEstimates = true
})

type Result = { code?: string; error?: string } | undefined | null
const codeOf = (r: unknown) => (r as Result)?.code

// Entry points that CREATE something.
const createGates: Array<[string, () => Promise<unknown>]> = [
  ['createBlankEstimate', () => createBlankEstimate('p1')],
  ['createProjectAction', () => createProjectAction({} as never)],
  ['duplicateProjectAction', () => duplicateProjectAction('p1')],
  ['createClientAction', () => createClientAction(clientForm)],
]
// Entry points that EDIT existing data (refused only when paywalled).
const editGates: Array<[string, () => Promise<unknown>]> = [
  ['saveEstimate', () => saveEstimate(estimatePayload)],
  ['renameProjectAction', () => renameProjectAction('p1', 'New name')],
  ['updateClientAction', () => updateClientAction('c1', clientForm)],
  ['updateClientFieldsAction', () => updateClientFieldsAction('c1', { notes: 'Follow up' })],
]

describe('free company with exhausted credits', () => {
  it.each([...createGates, ...editGates])('%s proceeds with manual access enabled', async (_name, run) => {
    expect(codeOf(await run())).toBeUndefined()
  })

  it('creates a blank estimate successfully', async () => {
    expect(await createBlankEstimate('p1')).toMatchObject({ data: { estimateId: 'blank-estimate' } })
  })

  it.each([...createGates, ...editGates])('%s honors the administrator’s manual access setting', async (_name, run) => {
    manualEstimates = false
    const res = await run()
    expect(codeOf(res)).toBe('manual_estimates_disabled')
  })

  it('preserves the separate price book gate', async () => {
    expect(codeOf(await createFolder('Plumbing'))).toBe('paywalled')
  })

  it('the neutral agent createEstimate (MCP / chat / WhatsApp) refuses', async () => {
    const { checkCredits } = await import('@/lib/billing/credit-ledger')
    vi.mocked(checkCredits).mockResolvedValueOnce({ allowed: false, balance: 0, shortfall: 1 })
    await expect(
      createEstimate({ companyId: 'co-1', projectId: 'p1', channel: 'mcp' })
    ).rejects.toThrow(/subscribe/i)
  })

  it('the agent createProject tool refuses with a message', async () => {
    const res = await createAgentProject({} as never, 'co-1', { name: 'Job' }, 'mcp')
    expect(res).toMatchObject({ ok: false })
    expect((res as { message: string }).message).toMatch(/subscribe/i)
  })
})

describe('out_of_credits company (Pro, subscription live, no credits)', () => {
  beforeEach(() => {
    companyRow = PRO_EMPTY
  })

  it.each(createGates)(
    '%s (no AI) is NOT blocked by billing for a subscriber',
    async (_name, run) => {
      const code = codeOf(await run())
      expect(code).not.toBe('paywalled')
      expect(code).not.toBe('out_of_credits')
    }
  )

  it.each(editGates)('%s is NOT blocked by billing (editing stays allowed)', async (_name, run) => {
    const code = codeOf(await run())
    expect(code).not.toBe('paywalled')
    expect(code).not.toBe('out_of_credits')
  })

  it('the neutral agent createEstimate names the Buy credits path', async () => {
    const { checkCredits } = await import('@/lib/billing/credit-ledger')
    vi.mocked(checkCredits).mockResolvedValueOnce({ allowed: false, balance: 0, shortfall: 1 })
    await expect(
      createEstimate({ companyId: 'co-1', projectId: 'p1', channel: 'mcp' })
    ).rejects.toThrow(/buy credits/i)
  })
})

describe('active company (credits left)', () => {
  it.each([...createGates, ...editGates])('%s is not blocked', async (_name, run) => {
    companyRow = { ...FREE_EMPTY, credit_balance: 40 }
    const code = codeOf(await run())
    expect(code).not.toBe('paywalled')
    expect(code).not.toBe('out_of_credits')
  })
})

describe('enforcement OFF: every gate is inert', () => {
  beforeEach(() => {
    enforcementEnabled = false
    companyRow = FREE_EMPTY
  })

  it.each([...createGates, ...editGates])('%s is not blocked', async (_name, run) => {
    const code = codeOf(await run())
    expect(code).not.toBe('paywalled')
    expect(code).not.toBe('out_of_credits')
  })
})

describe('failure policy: closed where AI runs, open where nothing paid runs', () => {
  it('an unreadable company row refuses every AI-spending op with the "unavailable" code', async () => {
    const { billingCreateDenied, BILLING_BLOCK_MESSAGES } = await import('@/lib/billing/access-guard')
    companyReadFails = true
    for (const op of ['estimate', 'refine', 'photo_batch', 'audio_minutes', 'price_research', 'chat'] as const) {
      const denied = await billingCreateDenied('co-1', op)
      expect(denied?.code, op).toBe('unavailable')
      expect(denied?.error).toBe(BILLING_BLOCK_MESSAGES.unavailable)
    }
    // The default op is the estimate: closed too.
    expect((await billingCreateDenied('co-1'))?.code).toBe('unavailable')
  })

  it('"unavailable" copy is plain: no paywall or credits wording', async () => {
    const { BILLING_BLOCK_MESSAGES } = await import('@/lib/billing/access-guard')
    expect(BILLING_BLOCK_MESSAGES.unavailable).toBe("We couldn't check your account right now. Please try again.")
    expect(BILLING_BLOCK_MESSAGES.unavailable).not.toMatch(/credit|subscribe|upgrade/i)
  })

  it('a non-AI caller (draft project) opts out with failOpen and is never blocked', async () => {
    const { billingCreateDenied } = await import('@/lib/billing/access-guard')
    companyReadFails = true
    expect(await billingCreateDenied('co-1', 'estimate', { failOpen: true })).toBeNull()
  })

  it('edit gate and unknown company stay open', async () => {
    const { billingCreateDenied, billingEditDenied } = await import('@/lib/billing/access-guard')
    companyReadFails = true
    expect(await billingEditDenied('co-1')).toBeNull()
    expect(await billingCreateDenied(null)).toBeNull()
  })

  it('the capture screen context stays open (display only)', async () => {
    const { getCaptureGateContext } = await import('@/lib/billing/access-guard')
    companyReadFails = true
    expect(await getCaptureGateContext('co-1')).toEqual({ state: 'active' })
  })

  it('creditBlockState reports "unavailable" so routes answer 503, not a 402 wall', async () => {
    const { creditBlockState } = await import('@/lib/billing/access-guard')
    companyReadFails = true
    expect(await creditBlockState('co-1', 'estimate')).toBe('unavailable')
  })
})
