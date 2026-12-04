'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { TierCard, type Tier } from './tier-card'
import { useTranslation } from '@/lib/i18n/use-translation'
import { BILLING_SESSION_ERRORS, pickUiError } from '@/lib/i18n/ui-error-message'
import { formatUsd } from '@/lib/billing/format-usd'
import { filterPlanBullets } from '@/lib/billing/plan-bullets'
import { SettingsCard } from '@/components/settings/settings-ui'
import { CheckoutSwitch, showCheckoutFailure } from './checkout-switch'
import type { OutstandingCheckout } from '@/lib/billing/subscription-checkout'

// Tier ranking — used to distinguish an upgrade ("Upgrade to Pro") from a
// lateral/downward switch ("Switch to Pro") relative to the user's current tier.
const TIER_RANK: Record<Tier, number> = { free: 0, pro: 1, business: 2 }

export type BillingInterval = 'month' | 'year'

// SEED-055: Pro is the only plan offered to customers. Free is simply where
// everyone starts (signup credits) and Business stays configured but hidden
// from every customer-facing surface. Filtered here, not deleted from TIERS, so
// re-offering a tier later is a one-line change.
const VISIBLE_TIERS: Tier[] = ['pro']

// Always shown first on the Pro card, whatever billing_config.featureBullets says.
const PRO_SCOPE_BULLET = '1 company · 1 user'
// Redesign 2026-11-20: the Free plan's "Add credits" card (which only said
// "subscribe first") is gone; the offer itself says top-ups come with Pro.
const PRO_TOPUP_BULLET = 'Buy extra credits when you need them'

interface TierCardsGridProps {
  currentTier: Tier | 'trial'
  annualPrices?: { pro?: number | null; business?: number | null }
  monthlyPricesCents?: { pro?: number | null; business?: number | null }
  // Per-tier marketing bullets sourced live from billing_config
  // (tiers[t].featureBullets), passed by the billing page. Falls back to the
  // hardcoded TIERS[].features below only when a tier is missing (defensive for
  // isolated renders / tests that don't wire the prop).
  featureBullets?: Partial<Record<Tier, string[]>>
  // The company's ACTUAL current billing interval — undefined means "unknown"
  // (keeps pre-Phase-UX behavior: the current tier is always shown as
  // disabled "Current plan" regardless of which toggle position is selected).
  // When known and it differs from the selected toggle position, the current
  // tier's card offers an enabled "Switch to annual"/"Switch to monthly" CTA
  // instead of a disabled "Current plan" — the monthly→annual upsell was
  // previously unreachable because `current` ignored interval entirely.
  currentInterval?: BillingInterval
  // False when the signed-in user is a company member, not the owner — billing
  // actions are owner-only server-side, so a non-owner's every CTA here would
  // otherwise 403 forever with no explanation. Defaults to true so existing
  // callers (which don't know about ownership) keep today's behavior.
  isOwner?: boolean
  canPurchase?: boolean
  // True when the company's subscription is scheduled to cancel at period end
  // (tier_cancelled_at set). The current tier's card then offers an enabled
  // "Resume subscription" CTA (via the billing portal's cancel-reversal flow)
  // instead of a disabled "Current plan" dead end. Defaults to false.
  pendingCancel?: boolean
  // Frame copy: the grid renders as a settings card whose header holds the
  // Monthly / Annual toggle.
  title?: ReactNode
  description?: ReactNode
  id?: string
  /** Extra classes on the card frame (the billing page highlights the offer). */
  className?: string
}

/**
 * Phase 112 — feature bullets are now CONFIG-SOURCED.
 *
 * Prices are sourced live from billing_config via monthlyPricesCents/annualPrices
 * props (see getMonthlyPriceDisplay/getAnnualDisplay below) — never hardcoded here.
 *
 * Feature bullets are likewise runtime-editable: the billing page reads
 * billing_config.tiers[t].featureBullets and passes them via the `featureBullets`
 * prop, so the super-admin panel edits them without a deploy. The TIERS[].features
 * arrays below are the STATIC FALLBACK only (isolated render / tests, or a tier
 * the prop omits). Their defaults mirror billing_config's featureBullets, which
 * were verified accurate against lib/entitlements.ts's tier-gating on 2026-07-06:
 *
 * - SEED-055: every plan has every feature; plans differ only by credits. Free
 *   and Pro share the same limits (20 photos per estimate), so no bullet promises
 *   a limit that no longer exists. Pro "photos per estimate" matches
 *   maxPhotosPerEstimate (20); Business keeps its 50.
 * - Business "Custom domain": matches customDomainEnabled=true (business-exclusive).
 * - "Custom branding" (pro): no code-level gate exists — aspirational/ungated
 *   copy, editable in the panel.
 * - Online payments are not a plan feature (owner decision XTM-D-20261121-feature-switches):
 *   they are switched per company, so no plan lists them as a bullet.
 */
const TIERS: Array<{
  tier: Tier
  name: string
  price?: string
  period: string
  features: string[]
  popular?: boolean
}> = [
  {
    tier: 'free',
    name: 'Free',
    price: '$0',
    period: 'month',
    features: [
      'All features included',
      'Free credits to try it',
      'Email support',
    ],
  },
  {
    tier: 'pro',
    name: 'Pro',
    period: 'month',
    popular: true,
    features: [
      '1 company · 1 user',
      'All features included',
      'Monthly credits that renew with your plan',
      '20 photos per estimate',
      'Custom branding',
      'Priority email support',
    ],
  },
  {
    tier: 'business',
    name: 'Business',
    period: 'month',
    features: [
      'Everything in Pro',
      '50 photos per estimate',
      'Phone + chat support',
    ],
  },
]

const PRODUCT_FEATURES = [...TIERS.flatMap(tier => tier.features), PRO_SCOPE_BULLET, PRO_TOPUP_BULLET]

export function TierCardsGrid({
  currentTier,
  annualPrices,
  monthlyPricesCents,
  featureBullets,
  currentInterval,
  isOwner = true,
  canPurchase = true,
  pendingCancel = false,
  title,
  description,
  id,
  className,
}: TierCardsGridProps) {
  const { t } = useTranslation()
  const [loading, setLoading] = useState<Tier | null>(null)
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('month')
  const [pendingSwitch, setPendingSwitch] = useState<{
    tier: Tier
    interval: BillingInterval
    outstanding: OutstandingCheckout
  } | null>(null)

  async function handleSelect(tier: Tier, replaceOperationId?: string) {
    if (tier === 'free') return
    setLoading(tier)
    try {
      const res = await fetch('/api/billing/create-checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: tier, billingInterval, replaceOperationId }),
      })
      const data = await res.json()
      if (res.status === 409 && data.code === 'checkout_conflict' && data.outstanding) {
        setPendingSwitch({ tier, interval: billingInterval, outstanding: data.outstanding })
        return
      }
      setPendingSwitch(null)
      if (!res.ok || !data.url) {
        showCheckoutFailure(t, data)
        return
      }
      window.location.href = data.url
    } catch {
      toast.error(localizedNotice(t, 'Could not start checkout. Please try again.'))
    } finally {
      setLoading(null)
    }
  }

  // Resume a subscription scheduled to cancel at period end — routes through
  // the same billing portal as "Manage Subscription" (Stripe's portal exposes
  // the cancel-reversal action there), never a dedicated checkout.
  async function handleResume(tier: Tier) {
    setLoading(tier)
    try {
      const res = await fetch('/api/billing/create-portal-session', { method: 'POST' })
      const data = await res.json()
      if (!res.ok || !data.url) {
        toast.error(localizedNotice(t, pickUiError(data?.error, BILLING_SESSION_ERRORS, 'Could not open subscription portal. Please try again.')))
        return
      }
      window.location.href = data.url
    } catch {
      toast.error(localizedNotice(t, 'Could not open subscription portal. Please try again.'))
    } finally {
      setLoading(null)
    }
  }

  function getMonthlyPriceDisplay(tier: Tier, fallback: string): string {
    if (tier === 'free') return fallback // free is always $0, not config-driven
    const cents = monthlyPricesCents?.[tier as 'pro' | 'business']
    if (cents == null) return fallback // defensive fallback if prop not passed (e.g. isolated render/test)
    return formatUsd(cents)
  }

  function getAnnualDisplay(tier: Tier) {
    if (tier === 'free') return null
    const annualCents = annualPrices?.[tier as 'pro' | 'business']
    const monthlyCents = monthlyPricesCents?.[tier as 'pro' | 'business']
    if (!annualCents) return null
    const perMonthDollars = (annualCents / 100 / 12).toFixed(2)
    const savePct = monthlyCents ? Math.round((1 - annualCents / (monthlyCents * 12)) * 100) : 0
    return {
      annualPrice: formatUsd(annualCents),
      annualPerMonth: `$${perMonthDollars}`,
      savePct: savePct > 0 ? savePct : null,
    }
  }

  const normalized: Tier = currentTier === 'trial' ? 'free' : currentTier
  const isPaidUser = normalized === 'pro' || normalized === 'business'
  const visibleTiers = TIERS.filter((tierItem) => VISIBLE_TIERS.includes(tierItem.tier))

  const intervalToggle = (
    <div
      role="group"
      aria-label={t('Billing interval')}
      className="inline-flex rounded-[var(--radius-md)] border border-[var(--glass-border)] bg-[var(--glass-bg-light)] p-0.5"
    >
      {(['month', 'year'] as const).map((interval) => (
        <button
          key={interval}
          type="button"
          aria-pressed={billingInterval === interval}
          disabled={loading !== null}
          onClick={() => {
            setPendingSwitch(null)
            setBillingInterval(interval)
          }}
          className={cn(
            'rounded-[calc(var(--radius-md)-2px)] px-3 py-1.5 text-sm font-medium transition-colors',
            billingInterval === interval
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {interval === 'month' ? t('Monthly') : t('Annual')}
        </button>
      ))}
    </div>
  )

  return (
    <SettingsCard
      id={id}
      className={className}
      title={title ?? t('Plan')}
      description={description}
      action={intervalToggle}
      bodyClassName="space-y-4"
    >
      {pendingSwitch && pendingSwitch.interval === billingInterval && (
        <CheckoutSwitch
          outstanding={pendingSwitch.outstanding}
          nextInterval={pendingSwitch.interval}
          disabled={!canPurchase || !isOwner || loading !== null}
          onConfirm={() => handleSelect(pendingSwitch.tier, pendingSwitch.outstanding.operationId)}
          onDismiss={() => setPendingSwitch(null)}
        />
      )}
      {!isOwner && (
        <p className="text-sm text-muted-foreground">
          {t('Only the company owner can manage billing.')}
        </p>
      )}

      <div className="space-y-8">
        {visibleTiers.map((tierItem) => {
          const annualDisplay = billingInterval === 'year' ? getAnnualDisplay(tierItem.tier) : null
          const monthlyPrice = getMonthlyPriceDisplay(tierItem.tier, tierItem.price ?? '$0')
          // Config-sourced bullets win; hardcoded TIERS[].features is the fallback.
          const configured = featureBullets?.[tierItem.tier] ?? tierItem.features
          const features =
            tierItem.tier === 'pro'
              ? [
                  ...(configured.includes(PRO_SCOPE_BULLET) ? [] : [PRO_SCOPE_BULLET]),
                  ...configured,
                  ...(configured.includes(PRO_TOPUP_BULLET) ? [] : [PRO_TOPUP_BULLET]),
                ]
              : configured
          const shownFeatures = filterPlanBullets(features).map(feature => {
            const source = PRODUCT_FEATURES.find(productFeature => productFeature === feature)
            return source ? t(source) : feature
          })
          // Free card is a portal-only downgrade path for paid users — render it
          // disabled (it never had a checkout wire-up; onSelect returns early)
          // so it doesn't read as an enabled no-op.
          const freeDisabledForPaid = tierItem.tier === 'free' && isPaidUser
          const ranksAbove = TIER_RANK[normalized] > TIER_RANK[tierItem.tier]

          const isCurrentTier = normalized === tierItem.tier
          const sameInterval = currentInterval === undefined || currentInterval === billingInterval
          // Current tier, cancellation scheduled → offer a way back instead of a
          // disabled dead end. Free has no subscription to resume.
          const isPendingCancelCurrent =
            isCurrentTier && sameInterval && pendingCancel && tierItem.tier !== 'free'
          // Current tier, but the toggle is on the OTHER interval and we know
          // the company's actual interval → an enabled interval-switch CTA
          // instead of a disabled "Current plan" for an unbuyable combination.
          const isIntervalSwitch =
            isCurrentTier && !sameInterval && currentInterval !== undefined && !isPendingCancelCurrent
          const current = isCurrentTier && sameInterval && !isPendingCancelCurrent

          const plan = t(tierItem.name)
          const selectedAmount = billingInterval === 'year'
            ? annualDisplay?.annualPrice
            : monthlyPricesCents?.[tierItem.tier as 'pro' | 'business'] != null ? monthlyPrice : undefined
          const ctaLabel =
            loading === tierItem.tier
              ? t('Redirecting…')
              : tierItem.tier === 'free'
                ? freeDisabledForPaid
                  ? t('Downgrade via portal')
                  : t('Get started')
                : isPendingCancelCurrent
                  ? t('Resume subscription')
                  : isIntervalSwitch
                    ? billingInterval === 'year'
                      ? t('Switch to annual')
                      : t('Switch to monthly')
                    : ranksAbove
                      ? t('Switch to {plan}', { plan })
                      : isPaidUser
                        ? t('Upgrade to {plan}', { plan })
                        : t('Subscribe to {plan}', { plan })

          return (
            <TierCard
              key={tierItem.tier}
              tier={tierItem.tier}
              name={tierItem.name}
              price={monthlyPrice}
              period={tierItem.period}
              features={shownFeatures}
              popular={visibleTiers.length > 1 && tierItem.popular}
              showName={visibleTiers.length > 1}
              current={current}
              showAnnual={billingInterval === 'year'}
              annualPrice={annualDisplay?.annualPrice}
              annualPerMonth={annualDisplay?.annualPerMonth}
              savePct={annualDisplay?.savePct}
              ctaLabel={ctaLabel}
              ctaNote={!isPaidUser && tierItem.tier !== 'free'
                ? selectedAmount ? 'Due today before discounts and taxes: {amount}' : 'Cancel anytime.'
                : undefined}
              ctaNoteValues={selectedAmount ? { amount: selectedAmount } : undefined}
              disabled={freeDisabledForPaid || !isOwner || !canPurchase || loading !== null}
              currentLabel="Current plan"
              popularLabel="Most popular"
              onSelect={() =>
                isPendingCancelCurrent ? handleResume(tierItem.tier) : handleSelect(tierItem.tier)
              }
            />
          )
        })}
      </div>
    </SettingsCard>
  )
}
