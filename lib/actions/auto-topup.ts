'use server'

import { resolveSavedCard } from '@/lib/billing/saved-card'
import { createClient } from '@/lib/supabase/server'
import { requireServiceClient } from '@/lib/supabase/service'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { requireCompanyOwner } from '@/lib/auth/require-company-role'
import { assertWritable } from '@/lib/demo/guard'
import { getBillingConfig } from '@/lib/billing/billing-config'
import { getSaasSalesAvailability, SAAS_SALES_CLOSED_MESSAGE } from '@/lib/billing/saas-sales'
import { getStripeClient } from '@/lib/billing/stripe-client'
import { isTopupEligible } from '@/lib/billing/topup-eligibility'
import { resolveBillingCurrency, resolvePackPrice } from '@/lib/billing/billing-currency'
import { revalidatePath } from 'next/cache'

/**
 * Phase 153 (CREDITUI-07) — tenant-facing auto-top-up settings actions.
 *
 * Mirrors lib/actions/settings.ts's getAuthContext pattern. The
 * payment-method-exists + pack-index-range checks here are NOT optional
 * client-side niceties — CONTEXT.md and research Pitfall 2 both flag this
 * as the server-side guard that prevents a company from ending up
 * enabled-but-unchargeable (client bypass, or a payment method later
 * detached in the Stripe Dashboard).
 */
async function getAuthContext(): Promise<
  { error: string } | { companyId: string }
> {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' as const }

  const activeCompanyId = await getActiveCompanyId()
  if (!activeCompanyId) return { error: 'No company found' as const }

  // Billing is owner-only — a member (or admin) can never manage auto top-up.
  try {
    await requireCompanyOwner(activeCompanyId)
  } catch {
    return { error: 'Only the company owner can manage billing.' as const }
  }

  const denied = await assertWritable()
  if (denied) return denied

  return { companyId: activeCompanyId }
}

export async function saveAutoTopupSettings(input: {
  thresholdCredits: number
  packIndex: number
}): Promise<{ success: true } | { error: string }> {
  const ctx = await getAuthContext()
  if ('error' in ctx) return ctx

  if (!(await getSaasSalesAvailability(ctx.companyId)).canPurchase) {
    return { error: SAAS_SALES_CLOSED_MESSAGE }
  }

  const cfg = await getBillingConfig()
  if (!cfg.autoTopupEnabled) {
    return { error: 'Auto top-up is not available right now.' }
  }

  if (!Number.isInteger(input.thresholdCredits) || input.thresholdCredits <= 0) {
    return { error: 'Enter a valid threshold amount.' }
  }
  if (!Number.isInteger(input.packIndex) || !cfg.topUpPacks[input.packIndex]) {
    return { error: 'Invalid top-up pack selected.' }
  }

  // Audit fix: an unbounded threshold means a typo (100000 instead of 1000)
  // is always "under threshold", so the company gets charged the pack price
  // every hour (only the 1h cooldown brakes it — ~$2,400/day at worst). Cap
  // the threshold relative to the selected pack's credits, and add an
  // absolute ceiling regardless of pack.
  const candidatePack = cfg.topUpPacks[input.packIndex]
  const maxThresholdForPack = candidatePack.credits * 5
  const ABSOLUTE_THRESHOLD_CEILING = 100_000
  const effectiveMax = Math.min(maxThresholdForPack, ABSOLUTE_THRESHOLD_CEILING)
  if (input.thresholdCredits > effectiveMax) {
    return {
      error: `Threshold must be ${effectiveMax.toLocaleString('en-US')} credits or fewer for the selected pack.`,
    }
  }

  const svc = requireServiceClient()
  const { data: company } = await svc
    .from('companies')
    .select('stripe_customer_id, tier, stripe_subscription_status, stripe_subscription_id, currency_code')
    .eq('id', ctx.companyId)
    .maybeSingle()

  const companyRow = company as {
    stripe_customer_id?: string | null
    tier?: string | null
    stripe_subscription_status?: string | null
    stripe_subscription_id?: string | null
    currency_code?: string | null
  } | null

  // Auto top-up, like packs, is for subscribers only (owner decision
  // 2026-11-09). Enforced here, on the server, regardless of what the UI shows.
  if (
    !isTopupEligible(
      companyRow?.tier,
      companyRow?.stripe_subscription_status,
      companyRow?.stripe_subscription_id,
    )
  ) {
    return { error: 'Auto top-up is available on paid plans. Subscribe to a plan to turn it on.' }
  }

  const stripeCustomerId = companyRow?.stripe_customer_id
  if (!stripeCustomerId) {
    return { error: 'Add a payment method before enabling auto top-up.' }
  }

  // Pitfall 2 — verify server-side, independent of any client claim, that a
  // card the charge can use actually exists before persisting enabled: true.
  // Credits plan 2026-11-20: the subscription's card counts (resolveSavedCard,
  // the same lookup the charge uses), so no second card entry is needed.
  const stripe = await getStripeClient()
  const card = await resolveSavedCard(stripe, stripeCustomerId, companyRow?.stripe_subscription_id ?? null)
  if (!card) {
    return { error: 'Add a payment method before enabling auto top-up.' }
  }

  // Snapshot the pack the tenant is authorizing (price + credits) so a later
  // admin reorder/reprice of billing_config.topUpPacks cannot change what this
  // company gets charged; auto_topup_pack_index is kept as a legacy fallback.
  // The snapshot is in the company's billing currency (BRL for Brazil, else USD)
  // so the later off-session charge uses exactly what the tenant saw.
  const selectedPack = cfg.topUpPacks[input.packIndex]
  const selectedPrice = resolvePackPrice(
    selectedPack,
    resolveBillingCurrency({ currency_code: companyRow?.currency_code }, cfg.brlPricingEnabled === true),
  )
  const { error } = await svc
    .from('companies')
    .update({
      auto_topup_enabled: true,
      auto_topup_threshold_credits: input.thresholdCredits,
      auto_topup_pack_index: input.packIndex,
      auto_topup_pack_price_cents: selectedPrice.priceCents,
      auto_topup_pack_credits: selectedPack.credits,
    })
    .eq('id', ctx.companyId)

  if (error) return { error: 'Could not save auto top-up settings. Please try again.' }

  revalidatePath('/settings/billing')
  return { success: true }
}

export async function disableAutoTopup(): Promise<{ success: true } | { error: string }> {
  const ctx = await getAuthContext()
  if ('error' in ctx) return ctx

  const svc = requireServiceClient()
  const { error } = await svc
    .from('companies')
    .update({ auto_topup_enabled: false })
    .eq('id', ctx.companyId)

  if (error) return { error: 'Could not turn off auto top-up. Please try again.' }

  revalidatePath('/settings/billing')
  return { success: true }
}
