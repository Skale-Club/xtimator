import { type NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { requireCompanyOwner } from '@/lib/auth/require-company-role'
import { getStripeClient } from '@/lib/billing/stripe-client'
import { ensureStripeCustomer } from '@/lib/billing/stripe-customer'
import { isTwaRequest, TWA_PURCHASE_BLOCKED_BODY } from '@/lib/pwa/twa-context'
import { demoGuardResponse } from '@/lib/demo/guard'
import { getCanonicalBaseUrl } from '@/lib/utils/site-url'
import { rateLimit } from '@/lib/ratelimit'
import { getBillingConfig } from '@/lib/billing/billing-config'
import { getSaasSalesAvailability, SAAS_SALES_CLOSED_MESSAGE } from '@/lib/billing/saas-sales'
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
 * Phase 153 (CREDITUI-07) — mode:'setup' Checkout Session for capturing a
 * reusable payment method OUTSIDE a live purchase. Mirrors
 * create-topup-session/route.ts's auth/demo-guard/company-lookup shape
 * exactly. No line_items (nothing is purchased here) — the webhook's
 * autotopup_setup arm attaches the resulting payment method as the
 * customer's default once the session completes.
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

  const blocked = await demoGuardResponse()
  if (blocked) return blocked

  const companyId = await getActiveCompanyId()

  // Billing is owner-only — a member (or admin) can never enable auto top-up.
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
        .select('id, stripe_customer_id, tier, stripe_subscription_status, stripe_subscription_id')
        .eq('id', companyId)
        .maybeSingle()
    : { data: null }

  if (!company?.id) {
    return NextResponse.json({ error: 'Company not found' }, { status: 400 })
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

  if (!(await getSaasSalesAvailability(company.id)).canPurchase) {
    return NextResponse.json({ error: SAAS_SALES_CLOSED_MESSAGE, code: 'sales_closed' }, { status: 403 })
  }
  if (!(await getBillingConfig()).autoTopupEnabled) {
    return NextResponse.json({ error: 'Auto top-up is not available right now.' }, { status: 403 })
  }

  const stripe = await getStripeClient()

  // Fix 4b — a double-click must not mint TWO setup Checkout Sessions.
  const idempotencyKey = `autotopup-setup:${company.id}:${Math.floor(Date.now() / 60000)}`

  const session = await stripe.checkout.sessions.create(
    {
      mode: 'setup',
      // Always a persisted Stripe Customer — never an orphan created ad hoc by
      // Checkout (see lib/billing/stripe-customer.ts).
      customer: await ensureStripeCustomer(stripe, company.id as string),
      success_url: `${getCanonicalBaseUrl()}/settings/billing?autotopup_setup=1`,
      cancel_url: `${getCanonicalBaseUrl()}/settings/billing?autotopup_setup=cancelled`,
      metadata: {
        type: 'autotopup_setup',
        companyId: company.id,
      },
    },
    { idempotencyKey }
  )

  return NextResponse.json({ url: session.url })
}
