import { type NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { requireCompanyOwner } from '@/lib/auth/require-company-role'
import { getStripeClient } from '@/lib/billing/stripe-client'
import { portalConfigurationParam, resolveManagementPortalConfigurationId } from '@/lib/billing/stripe-portal-config'
import { getSaasSalesAvailability, SAAS_MANAGEMENT_PORTAL_UNAVAILABLE_MESSAGE } from '@/lib/billing/saas-sales'
import { isTwaRequest, TWA_PURCHASE_BLOCKED_BODY } from '@/lib/pwa/twa-context'
import { demoGuardResponse } from '@/lib/demo/guard'
import { getCanonicalBaseUrl } from '@/lib/utils/site-url'
import { rateLimit } from '@/lib/ratelimit'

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

export async function POST(_request: NextRequest) {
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

  // Read-only demo: never open the real Stripe billing portal.
  const blocked = await demoGuardResponse()
  if (blocked) return blocked

  const companyId = await getActiveCompanyId()

  // Billing is owner-only — a member (or admin) can never open the portal.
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
        .select('id, stripe_customer_id')
        .eq('id', companyId)
        .maybeSingle()
    : { data: null }

  if (!company?.stripe_customer_id) {
    return NextResponse.json(
      { error: 'No active Stripe subscription found' },
      { status: 400 }
    )
  }

  const [stripe, sales] = await Promise.all([getStripeClient(), getSaasSalesAvailability(company.id)])
  const configuration = sales.canPurchase
    ? await portalConfigurationParam(stripe)
    : { configuration: await resolveManagementPortalConfigurationId(stripe) }

  if (!sales.canPurchase && !configuration.configuration) {
    return NextResponse.json({ error: SAAS_MANAGEMENT_PORTAL_UNAVAILABLE_MESSAGE }, { status: 503 })
  }

  const session = await stripe.billingPortal.sessions.create({
    ...configuration,
    customer: company.stripe_customer_id,
    return_url: `${getCanonicalBaseUrl()}/settings/billing`,
  })

  return NextResponse.json({ url: session.url })
}
