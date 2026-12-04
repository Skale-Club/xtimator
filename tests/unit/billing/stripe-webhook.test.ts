import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { notifyOps } from '@/lib/observability/ops-alert'

// Stripe mock: class-based so constructors work (Phase 08 pattern)
const mockConstructEvent = vi.fn()
const mockSubscriptionsRetrieve = vi.fn()
// Cancel-superseded-subscription safety net (checkout.session.completed arm).
const mockSubscriptionsCancel = vi.fn()
// Phase 153 Plan 03 (CREDITUI-07): autotopup_setup arm mocks.
const mockSetupIntentRetrieve = vi.fn()
const mockCustomersUpdate = vi.fn()


// Business-event fixtures mock the extracted signature/inbox boundaries. Real
// signature verification and recoverable lease RPCs are tested separately.
vi.mock('@/lib/billing/stripe-signature', () => ({
  verifyStripeSignature: (...args: unknown[]) => {
    try { return mockConstructEvent(...args) } catch { return null }
  },
}))
vi.mock('@/lib/billing/stripe-event-inbox', async () => {
  const { legacyStripeInboxBoundary } = await import('@/tests/fixtures/stripe-webhook-boundaries')
  return legacyStripeInboxBoundary()
})
vi.mock('@/lib/billing/stripe-refund-resolution', async () => {
  const { legacyStripeRefundBoundary } = await import('@/tests/fixtures/stripe-webhook-boundaries')
  return legacyStripeRefundBoundary()
})

vi.mock('@/lib/billing/stripe-client', () => ({
  // route.ts selects the PLAN item by this tag (never items.data[0], which can
  // be the seat item) — the mock must export it or every arm that touches
  // subscription items throws.
  SEAT_ITEM_METADATA_KIND: 'seat',
  getStripeClient: vi.fn().mockResolvedValue({
    webhooks: { constructEvent: mockConstructEvent },
    subscriptions: { retrieve: mockSubscriptionsRetrieve, cancel: mockSubscriptionsCancel },
    setupIntents: { retrieve: mockSetupIntentRetrieve },
    customers: { update: mockCustomersUpdate },
  }),
  // Mirror of the real resolvePendingCancelAt (cancel_at wins; legacy
  // cancel_at_period_end falls back to the plan item's period end).
  resolvePendingCancelAt: (sub: { cancel_at?: number | null; cancel_at_period_end?: boolean; items?: { data?: Array<{ current_period_end?: number; metadata?: { kind?: string } }> } }) => {
    if (typeof sub.cancel_at === 'number' && Number.isFinite(sub.cancel_at)) {
      return new Date(sub.cancel_at * 1000).toISOString()
    }
    if (sub.cancel_at_period_end === true) {
      const items = sub.items?.data ?? []
      const planItem = items.find((it) => it?.metadata?.kind !== 'seat') ?? items[0]
      const pe = planItem?.current_period_end
      return typeof pe === 'number' && Number.isFinite(pe) ? new Date(pe * 1000).toISOString() : null
    }
    return null
  },
  // Fix 1: route.ts now imports readPeriodEnd from this module — mirror the
  // real implementation (find the PLAN item, read its current_period_end)
  // rather than leaving it undefined, which would throw on every call site.
  readPeriodEnd: (sub: { items?: { data?: Array<{ current_period_end?: number; metadata?: { kind?: string } }> } } | null | undefined) => {
    const items = sub?.items?.data ?? []
    const planItem = items.find((it) => it?.metadata?.kind !== 'seat') ?? items[0]
    const periodEnd = planItem?.current_period_end
    return typeof periodEnd === 'number' && Number.isFinite(periodEnd)
      ? new Date(periodEnd * 1000).toISOString()
      : null
  },
}))

const mockUpdate = vi.fn()
const mockEq = vi.fn()
// stripe_customer_id backfill (persistStripeCustomerId) chains
// .update(...).eq('id', companyId).is('stripe_customer_id', null) — a
// SECOND filter after .eq(), unlike every other .update().eq() call site in
// the route, which is awaited directly. Attaching `.is` onto the Promise
// mockEq returns lets BOTH styles work off the same mock: awaited directly
// it resolves normally, and `.is(...)` is still callable on it.
const mockIs = vi.fn()
const mockInsert = vi.fn()
// customer.subscription.deleted now resolves the company BEFORE clearing the
// subscription id via svc.from('companies').select('id').eq(...).maybeSingle().
// Provide the select chain so the handler doesn't throw "select is not a function".
const mockMaybeSingle = vi.fn()
const mockSelect = vi.fn()
const mockResolutionMaybeSingle = vi.fn()
// B5 (at-most-once fix): on a thrown handler error, the route deletes the
// dedup row via .from('processed_stripe_events').delete().eq('event_id', ...).
const mockDedupDeleteEq = vi.fn()
const mockDedupDelete = vi.fn().mockImplementation(() => ({ eq: mockDedupDeleteEq }))

vi.mock('@/lib/supabase/service', () => ({
  requireServiceClient: vi.fn().mockReturnValue({
    from: vi.fn().mockImplementation((table: string) => {
      if (table === 'processed_stripe_events') {
        return { insert: mockInsert, delete: mockDedupDelete }
      }
      return { insert: mockInsert, update: mockUpdate, select: mockSelect }
    }),
  }),
}))

// This suite owns subscription row transitions; credit delivery is exercised
// by stripe-credit-grant.test.ts with its own failure/success expectations.
vi.mock('@/lib/billing/billing-config', () => ({
  getBillingConfig: vi.fn().mockResolvedValue({
    tiers: { pro: { monthlyCreditGrant: 3000 }, business: { monthlyCreditGrant: 12000 } },
  }),
}))
vi.mock('@/lib/billing/credit-ledger', () => ({
  grantCredits: vi.fn().mockResolvedValue({ applied: true }),
  grantMonthlyLot: vi.fn().mockResolvedValue({ applied: true }),
  closeMonthlyLots: vi.fn().mockResolvedValue({ expired: 0 }),
}))

// Phase 175 (PLAT-01) test-safety: route.ts now imports notifyOps, which
// carries a dedupeKey and would otherwise attempt a real Upstash SETNX
// round-trip (this file's @/lib/supabase/service mock is module-wide and its
// Redis is unmocked).
vi.mock('@/lib/observability/ops-alert', () => ({
  notifyOps: vi.fn().mockResolvedValue(undefined),
}))

vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_test')
// Price env vars for resolveTierFromPriceId (customer.subscription.updated arm).
vi.stubEnv('STRIPE_PRICE_PRO', 'price_pro_test')
vi.stubEnv('STRIPE_PRICE_PRO_ANNUAL', 'price_pro_annual_test')
vi.stubEnv('STRIPE_PRICE_BUSINESS', 'price_biz_test')
vi.stubEnv('STRIPE_PRICE_BUSINESS_ANNUAL', 'price_biz_annual_test')

const { POST } = await import('@/app/api/webhooks/stripe/route')

function makeRequest(body = '{}') {
  return new NextRequest('http://localhost/api/webhooks/stripe', {
    method: 'POST',
    body,
    headers: {
      'stripe-signature': 'sig_test',
      'Content-Type': 'application/json',
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSubscriptionsRetrieve.mockImplementation(async () => {
    const event = mockConstructEvent.mock.results.at(-1)?.value
    return event?.type === 'customer.subscription.updated'
      ? event.data.object
      : { status: 'active', items: { data: [] } }
  })
  // Default: dedup insert succeeds (no duplicate)
  mockInsert.mockResolvedValue({ error: null })
  // Default: update chain returns eq which resolves cleanly — and also
  // exposes .is() for the persistStripeCustomerId chain (see mockIs above).
  const guarded = { select: () => ({ maybeSingle: async () => ({ error: null, data: { id: 'updated' } }) }) }
  mockIs.mockReturnValue(guarded)
  mockEq.mockImplementation(() => Object.assign(Promise.resolve({ error: null }), guarded, {
    is: mockIs,
    eq: vi.fn(() => guarded),
  }))
  mockUpdate.mockReturnValue({ eq: mockEq })
  // Default: select('id').eq(...).maybeSingle() resolves to no matching company
  // (the deleted-subscription pre-lookup); keeps the handler off the CRM path.
  mockMaybeSingle.mockResolvedValue({ data: { id: 'company-checkout' } })
  // Phase 180: the signed-event company guard performs a read-only mapping
  // with select('id') before idempotency or handler effects.
  mockResolutionMaybeSingle.mockResolvedValue({
    data: { id: 'company-invoice' },
    error: null,
  })
  mockSelect.mockImplementation((columns: string) => ({
    eq: vi.fn().mockReturnValue({
      maybeSingle:
        columns === 'id' ? mockResolutionMaybeSingle : mockMaybeSingle,
    }),
  }))
  // Phase 153 Plan 03 defaults.
  mockSetupIntentRetrieve.mockResolvedValue({ payment_method: 'pm_test' })
  mockCustomersUpdate.mockResolvedValue({})
  mockDedupDeleteEq.mockResolvedValue({ error: null })
  mockSubscriptionsCancel.mockResolvedValue({})
})

describe('POST /api/webhooks/stripe — signature verification (STRIPE-02)', () => {
  it('rejects requests with invalid signature — returns 400', async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error('No signatures found')
    })
    const res = await POST(makeRequest())
    expect(res.status).toBe(400)
  })

  it('does not echo the SDK verification reason to the caller', async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error('No signatures found matching the expected signature for payload')
    })
    const res = await POST(makeRequest())
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('Invalid signature')
  })

  it('accepts requests with valid Stripe signature', async () => {
    mockConstructEvent.mockReturnValue({
      id: 'evt_ok',
      type: 'unknown_event',
      data: { object: {} },
    })
    const res = await POST(makeRequest())
    expect(res.status).toBe(200)
  })
})

describe('POST /api/webhooks/stripe — checkout.session.completed (STRIPE-02)', () => {
  it('updates companies.tier, stripe_customer_id, stripe_subscription_id, clears tier_trial_ends_at AND tier_cancelled_at', async () => {
    mockConstructEvent.mockReturnValue({
      id: 'evt_checkout',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test',
          mode: 'subscription',
          customer: 'cus_123',
          subscription: 'sub_456',
          metadata: { companyId: 'company-abc', plan: 'pro' },
        },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        tier: 'pro',
        stripe_customer_id: 'cus_123',
        stripe_subscription_id: 'sub_456',
        tier_trial_ends_at: null,
        // Re-subscribe after a lapse must clear the stale pending-cancel marker,
        // or page.tsx renders "plan ends on <past date>" for an active payer.
        tier_cancelled_at: null,
      })
    )
    // Phase 175 (PLAT-01): platform revenue event — DISTINCT from
    // tenant_payment_received (Stripe Connect, a customer paying a tenant).
    expect(notifyOps).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'subscription_payment_received',
        dedupeKey: 'subscription_payment_received:evt_checkout',
      })
    )
  })

  it('sets tier=business from session.metadata.plan', async () => {
    mockConstructEvent.mockReturnValue({
      id: 'evt_checkout_biz',
      type: 'checkout.session.completed',
      data: {
        object: {
          mode: 'subscription',
          customer: 'cus_biz',
          subscription: 'sub_biz',
          metadata: { companyId: 'company-biz', plan: 'business' },
        },
      },
    })

    await POST(makeRequest())

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ tier: 'business' })
    )
  })
})

describe('POST /api/webhooks/stripe — checkout.session.completed autotopup_setup (CREDITUI-07)', () => {
  it('retrieves the SetupIntent and sets the customer default_payment_method', async () => {
    mockSetupIntentRetrieve.mockResolvedValue({ payment_method: 'pm_new_default' })

    mockConstructEvent.mockReturnValue({
      id: 'evt_autotopup_setup',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_setup_test',
          mode: 'setup',
          customer: 'cus_autotopup',
          setup_intent: 'seti_test',
          metadata: { type: 'autotopup_setup', companyId: 'company-autotopup' },
        },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    expect(mockSetupIntentRetrieve).toHaveBeenCalledWith('seti_test')
    expect(mockCustomersUpdate).toHaveBeenCalledWith('cus_autotopup', {
      invoice_settings: { default_payment_method: 'pm_new_default' },
    })
  })

  it('does NOT fall through to the subscription-mode companies.update call (Pitfall 1 regression guard)', async () => {
    mockConstructEvent.mockReturnValue({
      id: 'evt_autotopup_setup_2',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_setup_test_2',
          mode: 'setup',
          customer: 'cus_autotopup_2',
          setup_intent: 'seti_test_2',
          metadata: { type: 'autotopup_setup', companyId: 'company-autotopup-2' },
        },
      },
    })

    await POST(makeRequest())

    // The only companies.update call in this arm is the stripe_customer_id
    // backfill (persistStripeCustomerId) — the subscription-mode update
    // (tier, stripe_subscription_id, tier_trial_ends_at, ...) must never fire.
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate).toHaveBeenCalledWith({ stripe_customer_id: 'cus_autotopup_2' })
    expect(mockUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ stripe_subscription_id: expect.anything() })
    )
  })
})

describe('POST /api/webhooks/stripe — invoice.paid (STRIPE-02)', () => {
  it('updates tier_renews_at from subscription.current_period_end', async () => {
    const periodEnd = 1800000000 // unix timestamp
    // Fix 1: current_period_end lives on the PLAN subscription item, not the
    // Subscription itself (API version 2026-04-22.dahlia) — see readPeriodEnd.
    mockSubscriptionsRetrieve.mockResolvedValue({
      status: 'active',
      items: { data: [{ current_period_end: periodEnd, price: { id: 'price_pro_test' }, metadata: {} }] },
    })
    // bySub (the primary stripe_subscription_id-mapping lookup) hits — this
    // test is the normal (non-fallback) path.
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-invoice', tier: 'pro' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_invoice_paid',
      type: 'invoice.paid',
      data: {
        object: { id: 'in_test', subscription: 'sub_456' },
      },
    })

    await POST(makeRequest())

    expect(mockSubscriptionsRetrieve).toHaveBeenCalledWith('sub_456')
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        tier_renews_at: new Date(periodEnd * 1000).toISOString(),
      })
    )
    // Phase 175 (PLAT-01): renewal payment — fired unconditionally on the
    // tier_renews_at update, not gated on the credit-grant lookup below it.
    expect(notifyOps).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'subscription_payment_received',
        dedupeKey: 'subscription_payment_received:evt_invoice_paid',
      })
    )
  })
})

describe('POST /api/webhooks/stripe — at-most-once fix (B5)', () => {
  it('clears the dedup row and returns 500 when the handler throws, so a retry is NOT treated as already-processed', async () => {
    mockSubscriptionsRetrieve.mockRejectedValueOnce(new Error('transient stripe error'))
    mockConstructEvent.mockReturnValue({
      id: 'evt_invoice_paid_fails',
      type: 'invoice.paid',
      data: {
        object: { id: 'in_test_fail', subscription: 'sub_456' },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(500)
    expect(mockDedupDelete).toHaveBeenCalled()
    expect(mockDedupDeleteEq).toHaveBeenCalledWith('event_id', 'evt_invoice_paid_fails')
    // The failure happened before the tier_renews_at update was reached.
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('POST /api/webhooks/stripe — invoice.payment_failed (STRIPE-02)', () => {
  it('returns 200 without calling companies.update (Stripe dunning handles retries)', async () => {
    mockConstructEvent.mockReturnValue({
      id: 'evt_payment_failed',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_failed' } },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('POST /api/webhooks/stripe — customer.subscription.deleted (STRIPE-02)', () => {
  it('sets tier=free, clears stripe_subscription_id and tier_renews_at', async () => {
    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_deleted',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_456' } },
    })

    await POST(makeRequest())

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        tier: 'free',
        stripe_subscription_id: null,
        tier_renews_at: null,
      })
    )
    expect(mockUpdate.mock.calls[0][0]).toHaveProperty('tier_cancelled_at')
  })
})

describe('POST /api/webhooks/stripe — checkout.session.completed supersede (B)', () => {
  it('retains the current binding when a delayed checkout identifies a different active subscription', async () => {
    // Pre-lookup returns an existing (different) subscription on the company.
    mockMaybeSingle.mockResolvedValueOnce({ data: { stripe_subscription_id: 'sub_old' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_checkout_supersede',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_supersede',
          mode: 'subscription',
          customer: 'cus_x',
          subscription: 'sub_new',
          metadata: { companyId: 'company-x', plan: 'pro' },
        },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(500)
    expect(mockSubscriptionsCancel).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(mockDedupDeleteEq).toHaveBeenCalledWith('event_id', 'evt_checkout_supersede')
  })

  it('does NOT cancel when the pre-existing subscription is the SAME id', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { stripe_subscription_id: 'sub_same' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_checkout_same',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_same',
          mode: 'subscription',
          customer: 'cus_x',
          subscription: 'sub_same',
          metadata: { companyId: 'company-x', plan: 'pro' },
        },
      },
    })

    await POST(makeRequest())

    expect(mockSubscriptionsCancel).not.toHaveBeenCalled()
  })
})

describe('POST /api/webhooks/stripe — customer.subscription.updated (B)', () => {
  it('maps the item price to a tier and sets tier_renews_at + clears tier_cancelled_at', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-upd' } })
    const periodEnd = 1900000000

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_updated',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_upd',
          cancel_at_period_end: false,
          cancel_at: null,
          // Fix 1: current_period_end lives on the PLAN subscription item.
          items: { data: [{ id: 'si_1', price: { id: 'price_biz_test' }, current_period_end: periodEnd, metadata: {} }] },
        },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        tier: 'business',
        tier_renews_at: new Date(periodEnd * 1000).toISOString(),
        tier_cancelled_at: null,
      })
    )
  })

  it('sets tier_cancelled_at from cancel_at when cancel_at_period_end is true', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-upd' } })
    const cancelAt = 1950000000

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_updated_cancel',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_upd_cancel',
          cancel_at_period_end: true,
          cancel_at: cancelAt,
          items: { data: [{ id: 'si_1', price: { id: 'price_pro_test' }, current_period_end: 1900000000, metadata: {} }] },
        },
      },
    })

    await POST(makeRequest())

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        tier: 'pro',
        tier_cancelled_at: new Date(cancelAt * 1000).toISOString(),
      })
    )
  })

  it('dahlia: cancel_at set with cancel_at_period_end false marks the pending cancellation', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-upd' } })
    const cancelAt = 1796752621

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_updated_dahlia_cancel',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_dahlia_cancel',
          status: 'active',
          cancel_at_period_end: false,
          cancel_at: cancelAt,
          items: { data: [{ id: 'si_1', price: { id: 'price_pro_test' }, current_period_end: cancelAt, metadata: {} }] },
        },
      },
    })

    await POST(makeRequest())

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ tier_cancelled_at: new Date(cancelAt * 1000).toISOString() })
    )
  })

  it('cancel_at_period_end true without cancel_at falls back to the period end', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-upd' } })
    const periodEnd = 1900000000

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_updated_period_fallback',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_period_fallback',
          cancel_at_period_end: true,
          cancel_at: null,
          items: { data: [{ id: 'si_1', price: { id: 'price_pro_test' }, current_period_end: periodEnd, metadata: {} }] },
        },
      },
    })

    await POST(makeRequest())

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ tier_cancelled_at: new Date(periodEnd * 1000).toISOString() })
    )
  })

  it('resume (cancel_at null, cancel_at_period_end false) clears tier_cancelled_at', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-upd' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_updated_resume',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_resume',
          cancel_at_period_end: false,
          cancel_at: null,
          items: { data: [{ id: 'si_1', price: { id: 'price_pro_test' }, current_period_end: 1900000000, metadata: {} }] },
        },
      },
    })

    await POST(makeRequest())

    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ tier_cancelled_at: null }))
  })

  it('does NOT overwrite tier when the price id is unknown', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-upd' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_updated_unknown',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_upd_unknown',
          cancel_at_period_end: false,
          cancel_at: null,
          items: { data: [{ id: 'si_1', price: { id: 'price_unknown' }, current_period_end: 1900000000, metadata: {} }] },
        },
      },
    })

    await POST(makeRequest())

    const payload = mockUpdate.mock.calls[0][0]
    expect(payload).not.toHaveProperty('tier')
    expect(payload).toHaveProperty('tier_renews_at')
  })
})

describe('POST /api/webhooks/stripe — event-ordering race fix (resolvePlatformEventCompanyId)', () => {
  beforeEach(() => {
    // Defensive reset: earlier describe blocks in this file queue
    // mockMaybeSingle.mockResolvedValueOnce(...) values (for a DIFFERENT
    // select's columns) that the outer vi.clearAllMocks() (call-history only)
    // does not drain. These tests exercise invoice.paid's grantCompany lookup
    // (columns 'id, tier', routed to mockMaybeSingle) and must not silently
    // inherit a leftover once-value queued by an unrelated earlier test.
    mockMaybeSingle.mockReset()
    mockMaybeSingle.mockResolvedValue({ data: null })
  })

  it('resolves companyId from invoice.parent.subscription_details.metadata.companyId when DB rows are not yet written (checkout.session.completed has not landed) and updates+backfills the company BY ID', async () => {
    // Simulate the race: neither stripe_subscription_id nor stripe_customer_id
    // is on the companies row yet, so the normal DB-mapping (bySub) lookup
    // misses; the SECOND mockMaybeSingle call is invoice.paid's byId fallback
    // lookup (keyed on resolvedCompanyId), which DOES find the row.
    mockResolutionMaybeSingle.mockResolvedValue({ data: null, error: null })
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null }) // bySub misses
      .mockResolvedValueOnce({ data: { id: 'company-race', tier: 'pro' } }) // byId (fallback) hits
    mockSubscriptionsRetrieve.mockResolvedValue({
      status: 'active',
      items: { data: [{ current_period_end: 1800000000, price: {}, metadata: {} }] },
    })

    mockConstructEvent.mockReturnValue({
      id: 'evt_race',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_race',
          subscription: 'sub_race',
          customer: 'cus_race',
          parent: {
            type: 'subscription_details',
            subscription_details: {
              subscription: 'sub_race',
              metadata: { companyId: 'company-race' },
            },
          },
        },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    // The fallback update targets the company BY ID (not by stripe_subscription_id,
    // which is exactly the column that's missing in this race).
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
      tier_renews_at: expect.any(String), stripe_subscription_id: 'sub_race', stripe_customer_id: 'cus_race',
    }))
    expect(mockIs).toHaveBeenCalledWith('stripe_subscription_id', null)
  })

  it('falls back to stripe.subscriptions.retrieve(...).metadata.companyId as a last resort when no metadata path and no DB row matches', async () => {
    mockResolutionMaybeSingle.mockResolvedValue({ data: null, error: null })
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null }) // bySub misses
      .mockResolvedValueOnce({ data: { id: 'company-fallback', tier: 'pro' } }) // byId (fallback) hits
    // First call is resolvePlatformEventCompanyId's last-resort fallback;
    // second is invoice.paid's own current_period_end read.
    mockSubscriptionsRetrieve
      .mockResolvedValueOnce({ metadata: { companyId: 'company-fallback' }, items: { data: [] } })
      .mockResolvedValueOnce({
        status: 'active',
        items: { data: [{ current_period_end: 1800000000, price: {}, metadata: {} }] },
      })

    mockConstructEvent.mockReturnValue({
      id: 'evt_race_2',
      type: 'invoice.paid',
      data: {
        object: { id: 'in_race_2', subscription: 'sub_race_2' },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    expect(mockSubscriptionsRetrieve).toHaveBeenCalledWith('sub_race_2')
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
      tier_renews_at: expect.any(String), stripe_subscription_id: 'sub_race_2',
    }))
  })

  it('retains the event for retry and notifies ops when the company truly cannot be resolved by any path', async () => {
    mockResolutionMaybeSingle.mockResolvedValue({ data: null, error: null })
    mockSubscriptionsRetrieve.mockResolvedValue({}) // no metadata.companyId anywhere

    mockConstructEvent.mockReturnValue({
      id: 'evt_unresolved',
      type: 'invoice.paid',
      data: {
        object: { id: 'in_unresolved', subscription: 'sub_unresolved' },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(500)
    expect(notifyOps).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'stripe_event_unresolved',
        dedupeKey: 'stripe_event_unresolved:evt_unresolved',
      })
    )
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('POST /api/webhooks/stripe — idempotency (STRIPE-04)', () => {
  it('returns 200 without re-processing when event_id already exists', async () => {
    mockConstructEvent.mockReturnValue({
      id: 'evt_duplicate',
      type: 'checkout.session.completed',
      data: {
        object: {
          mode: 'subscription',
          customer: 'cus_dup',
          subscription: 'sub_dup',
          metadata: { companyId: 'company-dup', plan: 'pro' },
        },
      },
    })

    // First call inserts successfully
    mockInsert.mockResolvedValueOnce({ error: null })
    await POST(makeRequest())
    const firstCallUpdateCount = mockUpdate.mock.calls.length

    // Second call — duplicate event_id
    mockInsert.mockResolvedValueOnce({ error: { code: '23505', message: 'duplicate key' } })
    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    // No additional update calls made for the duplicate
    expect(mockUpdate.mock.calls.length).toBe(firstCallUpdateCount)
  })
})

describe("POST /api/webhooks/stripe — Fix 3: DB errors on the event's purpose throw (500 + dedup row cleared)", () => {
  it('checkout.session.completed: a companies.update DB error returns 500 and clears the dedup row', async () => {
    // Explicit reset so this test's outcome never depends on whichever value
    // an earlier test happened to leave on this shared mock (vi.clearAllMocks()
    // clears call history, not the configured resolved value).
    mockSubscriptionsRetrieve.mockResolvedValue({
      status: 'active',
      items: { data: [{ current_period_end: 1800000000, price: {}, metadata: {} }] },
    })
    mockEq.mockResolvedValueOnce({ error: { message: 'db down' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_checkout_dberr',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_dberr',
          mode: 'subscription',
          customer: 'cus_dberr',
          subscription: 'sub_dberr',
          metadata: { companyId: 'company-dberr', plan: 'pro' },
        },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(500)
    expect(mockDedupDelete).toHaveBeenCalled()
    expect(mockDedupDeleteEq).toHaveBeenCalledWith('event_id', 'evt_checkout_dberr')
  })

  it('invoice.paid: a companies.update DB error returns 500 and clears the dedup row', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-invoice-dberr', tier: 'pro' } })
    mockSubscriptionsRetrieve.mockResolvedValue({
      status: 'active',
      items: { data: [{ current_period_end: 1800000000, price: {}, metadata: {} }] },
    })
    mockEq.mockResolvedValueOnce({ error: { message: 'db down' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_invoice_paid_dberr',
      type: 'invoice.paid',
      data: {
        object: { id: 'in_dberr', subscription: 'sub_dberr_2' },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(500)
    expect(mockDedupDelete).toHaveBeenCalled()
    expect(mockDedupDeleteEq).toHaveBeenCalledWith('event_id', 'evt_invoice_paid_dberr')
  })

  it('customer.subscription.updated: a companies.update DB error returns 500 and clears the dedup row', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'company-upd-dberr' } })
    mockEq.mockResolvedValueOnce({ error: { message: 'db down' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_updated_dberr',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_upd_dberr',
          cancel_at_period_end: false,
          cancel_at: null,
          items: { data: [{ id: 'si_1', price: { id: 'price_pro_test' }, current_period_end: 1900000000, metadata: {} }] },
        },
      },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(500)
    expect(mockDedupDelete).toHaveBeenCalled()
    expect(mockDedupDeleteEq).toHaveBeenCalledWith('event_id', 'evt_sub_updated_dberr')
  })

  it('customer.subscription.deleted: a companies.update DB error returns 500 and clears the dedup row', async () => {
    mockEq.mockResolvedValueOnce({ error: { message: 'db down' } })

    mockConstructEvent.mockReturnValue({
      id: 'evt_sub_deleted_dberr',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_del_dberr' } },
    })

    const res = await POST(makeRequest())

    expect(res.status).toBe(500)
    expect(mockDedupDelete).toHaveBeenCalled()
    expect(mockDedupDeleteEq).toHaveBeenCalledWith('event_id', 'evt_sub_deleted_dberr')
  })
})
