import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

/**
 * Phase 113 Wave-0 (RED) — top-up checkout route (TOPUP-02 route side).
 *
 * Route under test (lands in Plan 113-02):
 *   app/api/billing/create-topup-session/route.ts  (does NOT exist yet)
 *
 * Mirrors tests/unit/billing/checkout.test.ts: createClient mock +
 * getStripeClient mock returning { checkout: { sessions: { create } } }, plus a
 * demoGuardResponse mock (null = not blocked) and getBillingConfig (topUpPacks).
 *
 * RED driver: the import of the not-yet-created route module fails collection.
 * That module-not-found IS the expected Wave-0 RED state — the import is the
 * contract; 113-02 creates the route to flip it green. The cases below assert
 * the EXACT mode:'payment' inline-price session shape Wave-1 must satisfy.
 *
 * No real secrets — placeholder ids only.
 */

vi.mock('@/lib/billing/saas-sales', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/billing/saas-sales')>(),
  getSaasSalesAvailability: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/billing/stripe-client', () => ({ getStripeClient: vi.fn() }))
vi.mock('@/lib/queries/active-company', () => ({ getActiveCompanyId: vi.fn() }))
// Read-only demo guard: null = not blocked (mirror create-checkout-session).
vi.mock('@/lib/demo/guard', () => ({ demoGuardResponse: vi.fn().mockResolvedValue(null) }))
// topUpPacks the route reads to build the inline price_data.
vi.mock('@/lib/billing/billing-config', () => ({ getBillingConfig: vi.fn() }))
vi.mock('@/lib/auth/require-company-role', () => ({ requireCompanyOwner: vi.fn() }))
vi.mock('@/lib/billing/stripe-customer', () => ({ ensureStripeCustomer: vi.fn() }))
// FIX 3 — rate limit mock. Default allowed:true so every existing test keeps
// reaching Stripe; the dedicated 429 test below overrides it per-case.
vi.mock('@/lib/ratelimit', () => ({ rateLimit: vi.fn() }))
vi.mock('@/lib/billing/operations', () => ({
  findPendingCreditPurchase: vi.fn().mockResolvedValue(null),
  reserveBillingOperation: vi.fn(async (company_id, _kind, request_key, request) => ({ id: 'purchase-original', company_id, request_key, request, status: 'pending', stripe_object_id: null, created_at: new Date().toISOString() })),
  claimBillingOperation: vi.fn().mockResolvedValue('lease'),
  saveBillingOperation: vi.fn().mockResolvedValue(undefined),
  releaseBillingOperation: vi.fn().mockResolvedValue(undefined),
  canReplayStripeCreate: vi.fn().mockReturnValue(true),
}))

// NEXT_PUBLIC_APP_URL is intentionally left unstubbed — the route now builds
// success_url/cancel_url via getCanonicalBaseUrl() (lib/utils/site-url.ts),
// which falls through to the hardcoded https://xtimator.com fallback when no
// APP_ORIGIN/NEXT_PUBLIC_SITE_URL/NEXT_PUBLIC_APP_URL is set.

const { createClient } = await import('@/lib/supabase/server')
const { getStripeClient } = await import('@/lib/billing/stripe-client')
const { getActiveCompanyId } = await import('@/lib/queries/active-company')
const { getBillingConfig } = await import('@/lib/billing/billing-config')
const { requireCompanyOwner } = await import('@/lib/auth/require-company-role')
const { ensureStripeCustomer } = await import('@/lib/billing/stripe-customer')
const { rateLimit } = await import('@/lib/ratelimit')
// This import drives RED — the route does not exist yet (113-02 creates it).
const { POST } = await import('@/app/api/billing/create-topup-session/route')

const TOPUP_PACKS = [
  { credits: 1300, priceCents: 2000 },
  { credits: 3500, priceCents: 5000 },
  { credits: 7500, priceCents: 10000 },
]

function makeRequest(body: object) {
  return new NextRequest('http://localhost/api/billing/create-topup-session', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeSupabaseMock(
  claimsResult: { sub: string; email: string } | null,
  companyData: {
    id: string
    stripe_customer_id: string | null
    tier?: string | null
    stripe_subscription_status?: string | null
    currency_code?: string | null
  } | null
) {
  // SEED-055 Phase C: top-ups need a Pro company with a live subscription;
  // the default fixture is eligible, the gate tests override tier / status.
  const row = companyData
    ? { tier: 'pro', stripe_subscription_status: 'active', ...companyData }
    : companyData
  return {
    auth: {
      getClaims: vi.fn().mockResolvedValue({ data: { claims: claimsResult } }),
    },
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: row, error: null }),
    }),
  }
}

const mockSessionCreate = vi.fn()

const { getSaasSalesAvailability } = await import('@/lib/billing/saas-sales')

beforeEach(() => {
  vi.mocked(getSaasSalesAvailability).mockResolvedValue({ mode: 'open', canPurchase: true })
  vi.clearAllMocks()
  vi.mocked(getActiveCompanyId).mockResolvedValue('co_1')
  vi.mocked(getBillingConfig).mockResolvedValue({ topUpPacks: TOPUP_PACKS } as never)
  vi.mocked(requireCompanyOwner).mockResolvedValue({
    userId: 'user-1',
    companyId: 'co_1',
    role: 'owner',
  } as never)
  vi.mocked(ensureStripeCustomer).mockResolvedValue('cus_ensured')
  mockSessionCreate.mockResolvedValue({ url: 'https://checkout.stripe.com/pay/topup' })
  vi.mocked(getStripeClient).mockResolvedValue({
    checkout: { sessions: { create: mockSessionCreate } },
  } as never)
  vi.mocked(rateLimit).mockResolvedValue({ allowed: true, count: 1, max: 20 })
})

describe('SEED-055 Phase C: top-up checkout is Pro-with-live-subscription only', () => {
  it.each([
    ['free tier', { tier: 'free', stripe_subscription_status: null }],
    ['canceled subscription', { tier: 'pro', stripe_subscription_status: 'canceled' }],
    ['unpaid subscription', { tier: 'pro', stripe_subscription_status: 'unpaid' }],
  ])('403 topup_requires_subscription and no Stripe session: %s', async (_l, extra) => {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null, ...extra }
      ) as never
    )

    const res = await POST(makeRequest({ packIndex: 0 }))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.code).toBe('topup_requires_subscription')
    expect(mockSessionCreate).not.toHaveBeenCalled()
  })

  it.each(['active', 'trialing', 'past_due'])('allows a pro company with status=%s', async (status) => {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null, tier: 'pro', stripe_subscription_status: status }
      ) as never
    )

    const res = await POST(makeRequest({ packIndex: 0 }))

    expect(res.status).toBe(200)
    expect(mockSessionCreate).toHaveBeenCalledTimes(1)
  })
})

describe('top-up checkout currency (owner decision 2026-11-09)', () => {
  beforeEach(() => {
    vi.mocked(getBillingConfig).mockResolvedValue({
      brlPricingEnabled: true,
      topUpPacks: [
        { credits: 900, priceCents: 1000, priceCentsBrl: 5490 },
        { credits: 1900, priceCents: 2000, priceCentsBrl: 10990 },
        { credits: 5000, priceCents: 5000 }, // no BRL price: must fall back to USD
      ],
    } as never)
  })

  async function buy(packIndex: number, currency_code: string | null) {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null, currency_code }
      ) as never
    )
    return POST(makeRequest({ packIndex }))
  }

  it('charges a BRL company the BRL price in brl with the same credits', async () => {
    const res = await buy(1, 'BRL')
    expect(res.status).toBe(200)
    const arg = mockSessionCreate.mock.calls[0][0]
    expect(arg.line_items[0].price_data.currency).toBe('brl')
    expect(arg.line_items[0].price_data.unit_amount).toBe(10990)
    expect(arg.metadata.credits).toBe('1900')
  })

  it('charges a USD company the USD price in usd', async () => {
    const res = await buy(1, 'USD')
    expect(res.status).toBe(200)
    const arg = mockSessionCreate.mock.calls[0][0]
    expect(arg.line_items[0].price_data.currency).toBe('usd')
    expect(arg.line_items[0].price_data.unit_amount).toBe(2000)
  })

  it('flag OFF: a BRL company is charged the USD price in usd', async () => {
    vi.mocked(getBillingConfig).mockResolvedValue({
      brlPricingEnabled: false,
      topUpPacks: [{ credits: 1900, priceCents: 2000, priceCentsBrl: 10990 }],
    } as never)
    const res = await buy(0, 'BRL')
    expect(res.status).toBe(200)
    const arg = mockSessionCreate.mock.calls[0][0]
    expect(arg.line_items[0].price_data.currency).toBe('usd')
    expect(arg.line_items[0].price_data.unit_amount).toBe(2000)
  })

  it('a missing currency_code resolves to USD', async () => {
    await buy(0, null)
    const arg = mockSessionCreate.mock.calls[0][0]
    expect(arg.line_items[0].price_data.currency).toBe('usd')
    expect(arg.line_items[0].price_data.unit_amount).toBe(1000)
  })

  it('a BRL company buying a pack with no BRL price is charged in USD, never a USD amount in brl', async () => {
    await buy(2, 'BRL')
    const arg = mockSessionCreate.mock.calls[0][0]
    expect(arg.line_items[0].price_data.currency).toBe('usd')
    expect(arg.line_items[0].price_data.unit_amount).toBe(5000)
  })

  it('a BRL free company is still rejected (subscribers only)', async () => {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null, tier: 'free', stripe_subscription_status: null, currency_code: 'BRL' }
      ) as never
    )
    const res = await POST(makeRequest({ packIndex: 0 }))
    expect(res.status).toBe(403)
    expect(mockSessionCreate).not.toHaveBeenCalled()
  })
})

describe('POST /api/billing/create-topup-session (TOPUP-02 route)', () => {
  it("returns { url } and creates a mode:'payment' session for a valid packIndex", async () => {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null }
      ) as never
    )

    const res = await POST(makeRequest({ packIndex: 1 }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.url).toBe('https://checkout.stripe.com/pay/topup')
    expect(mockSessionCreate).toHaveBeenCalledTimes(1)

    const arg = mockSessionCreate.mock.calls[0][0]
    expect(arg.mode).toBe('payment')
    expect(arg.line_items[0].price_data.unit_amount).toBe(5000)
    expect(arg.line_items[0].price_data.currency).toBe('usd')
    // Every Xtimator product carries the brand image.
    expect(arg.line_items[0].price_data.product_data.images).toEqual([
      'https://xtimator.com/icons/icon-512.png',
    ])
    // Inline price_data ONLY — never a pre-created Price id.
    expect(arg.line_items[0]).not.toHaveProperty('price')
    expect(arg.metadata.type).toBe('credit_topup')
    expect(arg.metadata.companyId).toBe('co_1')
    // credits travels as a STRING in metadata (Stripe metadata is string-only).
    expect(arg.metadata.credits).toBe('3500')
    // success_url resolves via getCanonicalBaseUrl() — real https origin,
    // billing settings page (FIX-3).
    expect(arg.success_url).toMatch(/^https:\/\//)
    expect(arg.success_url).toContain('/settings/billing')
  })

  it("creates a session for packIndex: 2 (the $100 pack)", async () => {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null }
      ) as never
    )

    const res = await POST(makeRequest({ packIndex: 2 }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.url).toBe('https://checkout.stripe.com/pay/topup')
    expect(mockSessionCreate).toHaveBeenCalledTimes(1)

    const arg = mockSessionCreate.mock.calls[0][0]
    expect(arg.mode).toBe('payment')
    expect(arg.line_items[0].price_data.unit_amount).toBe(10000)
    expect(arg.line_items[0].price_data.currency).toBe('usd')
    expect(arg.line_items[0]).not.toHaveProperty('price')
    expect(arg.metadata.type).toBe('credit_topup')
    expect(arg.metadata.companyId).toBe('co_1')
    expect(arg.metadata.credits).toBe('7500')
  })

  it('rejects an out-of-range packIndex with 400', async () => {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null }
      ) as never
    )

    const res = await POST(makeRequest({ packIndex: 99 }))

    expect(res.status).toBe(400)
    expect(mockSessionCreate).not.toHaveBeenCalled()
  })

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(createClient).mockResolvedValue(makeSupabaseMock(null, null) as never)

    const res = await POST(makeRequest({ packIndex: 1 }))

    expect(res.status).toBe(401)
  })

  it('returns 429 and never calls Stripe when the rate limit is exceeded (FIX 3)', async () => {
    vi.mocked(createClient).mockResolvedValue(
      makeSupabaseMock(
        { sub: 'user-1', email: 'u@test.com' },
        { id: 'co_1', stripe_customer_id: null }
      ) as never
    )
    vi.mocked(rateLimit).mockResolvedValue({ allowed: false, count: 21, max: 20, retryAfter: 15 })

    const res = await POST(makeRequest({ packIndex: 1 }))
    const body = await res.json()

    expect(res.status).toBe(429)
    expect(body.code).toBe('rate_limit:billing_session')
    expect(res.headers.get('Retry-After')).toBe('15')
    expect(mockSessionCreate).not.toHaveBeenCalled()
    expect(ensureStripeCustomer).not.toHaveBeenCalled()
    expect(rateLimit).toHaveBeenCalledWith('billingSessionPerHour', 'co_1')
  })
})
