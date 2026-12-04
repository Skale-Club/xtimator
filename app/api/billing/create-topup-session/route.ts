import { type NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { requireCompanyOwner } from '@/lib/auth/require-company-role'
import { getStripeClient } from '@/lib/billing/stripe-client'
import { isTwaRequest, TWA_PURCHASE_BLOCKED_BODY } from '@/lib/pwa/twa-context'
import { demoGuardResponse } from '@/lib/demo/guard'
import { getBillingConfig } from '@/lib/billing/billing-config'
import { getSaasSalesAvailability, SAAS_SALES_CLOSED_MESSAGE } from '@/lib/billing/saas-sales'
import { buyCreditPack, resumeCreditPurchase, PAYMENT_PENDING, PaymentClosedError } from '@/lib/billing/credit-purchase'
import { findPendingCreditPurchase } from '@/lib/billing/operations'
import { ensureStripeCustomer } from '@/lib/billing/stripe-customer'
import { rateLimit } from '@/lib/ratelimit'
import { resolveBillingCurrency, resolvePackPrice } from '@/lib/billing/billing-currency'
import { isTopupEligible, TOPUP_REQUIRES_SUBSCRIPTION_BODY } from '@/lib/billing/topup-eligibility'

const RATE_LIMITED_RESPONSE = (retryAfter: number | undefined) =>
  NextResponse.json(
    { error: 'Too many billing requests. Please try again shortly.', code: 'rate_limit:billing_session' },
    { status: 429, headers: { 'Retry-After': String(retryAfter ?? 3600) } }
  )

const OWNER_REQUIRED_RESPONSE = () =>
  NextResponse.json(
    { error: 'Only the company owner can manage billing.' },
    { status: 403 }
  )

/**
 * Phase 113 (TOPUP-02 route side) — one-time credit top-up checkout.
 *
 * Mirrors create-checkout-session/route.ts (subscription) but uses
 * mode:'payment' with INLINE price_data driven entirely by
 * getBillingConfig().topUpPacks — NO pre-created Stripe Price. The pack
 * credits + price are looked up SERVER-SIDE by packIndex, never trusted from
 * the request body (research Pitfall 4). The credit grant happens later, in the
 * checkout.session.completed webhook arm keyed on metadata.type='credit_topup'.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Google Play policy: no purchase flow inside the Android TWA app.
  if (await isTwaRequest()) {
    return NextResponse.json(TWA_PURCHASE_BLOCKED_BODY, { status: 403 })
  }

  // Read-only demo: never start a real Stripe checkout.
  const blocked = await demoGuardResponse()
  if (blocked) return blocked

  const body = (await request.json().catch(() => null)) as { packIndex?: number; returnTo?: string; requestId?: string } | null
  const packIndex = Number(body?.packIndex)

  const companyId = await getActiveCompanyId()

  // Billing is owner-only — a member (or admin) can never buy credit packs.
  if (companyId) {
    try {
      await requireCompanyOwner(companyId)
    } catch {
      return OWNER_REQUIRED_RESPONSE()
    }

    // FIX 3 — rate limit AFTER auth+owner gate, BEFORE any Stripe call.
    const rl = await rateLimit('billingSessionPerHour', companyId)
    if (!rl.allowed) return RATE_LIMITED_RESPONSE(rl.retryAfter)
  }

  const { data: company } = companyId
    ? await supabase
        .from('companies')
        .select('id, stripe_customer_id, tier, stripe_subscription_status, stripe_subscription_id, currency_code')
        .eq('id', companyId)
        .maybeSingle()
    : { data: null }

  if (!company?.id) {
    return NextResponse.json({ error: 'Company not found' }, { status: 400 })
  }

  const [pending, sales] = await Promise.all([
    findPendingCreditPurchase(company.id),
    getSaasSalesAvailability(company.id),
  ])
  if (pending) {
    try {
      const result = await resumeCreditPurchase(await getStripeClient(), pending, { recoveryOnly: !sales.canPurchase })
      return NextResponse.json(result, { status: result.mode === 'pending' ? 202 : 200 })
    } catch (err) {
      if (err instanceof PaymentClosedError) return NextResponse.json({ error: err.message, code: err.code }, { status: 409 })
      return NextResponse.json(PAYMENT_PENDING, { status: 202 })
    }
  }

  if (!sales.canPurchase) {
    return NextResponse.json({ error: SAAS_SALES_CLOSED_MESSAGE, code: 'sales_closed' }, { status: 403 })
  }

  // SEED-055 Phase C: top-ups are sold to Pro companies with a live
  // subscription only (a free company must subscribe, not buy packs).
  if (!isTopupEligible(
      company.tier as string | null,
      company.stripe_subscription_status as string | null,
      company.stripe_subscription_id as string | null,
    )) {
    return NextResponse.json(TOPUP_REQUIRES_SUBSCRIPTION_BODY, { status: 403 })
  }

  const cfg = await getBillingConfig()
  const pack = Number.isInteger(packIndex) ? cfg.topUpPacks[packIndex] : undefined
  if (!pack) {
    return NextResponse.json({ error: 'Invalid pack' }, { status: 400 })
  }

  // Same credits in every currency; only the price differs. A pack with no BRL
  // price falls back to USD (resolvePackPrice), so display and charge agree.
  const { priceCents, currency } = resolvePackPrice(
    pack,
    resolveBillingCurrency(
      { currency_code: (company as { currency_code?: string | null }).currency_code },
      cfg.brlPricingEnabled === true
    )
  )

  const stripe = await getStripeClient()

  // Legacy clients share the durable purchase reservation with the one-click
  // route. A timeout, reload or another device cannot open a second payment.
  try {
    const result = await buyCreditPack({ stripe, companyId: company.id,
      requestId: typeof body?.requestId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.requestId) ? body.requestId : crypto.randomUUID(),
      request: { packIndex, pack, priceCents, currency,
        customerId: await ensureStripeCustomer(stripe, company.id), cardId: null, card: null,
        useOtherCard: true, returnTo: typeof body?.returnTo === 'string' ? body.returnTo : null },
    })
    return NextResponse.json(result, { status: result.mode === 'pending' ? 202 : 200 })
  } catch (err) {
    if (err instanceof PaymentClosedError) return NextResponse.json({ error: err.message, code: err.code }, { status: 409 })
    return NextResponse.json(PAYMENT_PENDING, { status: 202 })
  }
}
