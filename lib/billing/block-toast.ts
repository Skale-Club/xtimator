'use client'

import { toast } from 'sonner'
import {
  BILLING_SETTINGS_PATH,
  isBillingBlockCode,
  isBillingWallCode,
  type BillingBlockCode,
  type BillingWallCode,
} from '@/lib/billing/block-codes'
import { TWA_OUT_OF_CREDITS_COPY, readTwaCookieClient } from '@/lib/pwa/twa-signal'
import { openBuyCredits } from '@/components/billing/buy-credits'
import type { UiTranslate } from '@/lib/i18n/translator'
import { localizedNotice } from '@/lib/i18n/localized-notice'

type RouterLike = { push: (href: string) => void }

/**
 * State-specific copy for a billing block. Shared by the toast below and by
 * UpgradeModal (402 from the AI routes) so both surfaces always agree.
 * Paywalled -> subscribe. Out of credits -> buy credits.
 */
function billingBlockSource(code: BillingBlockCode) {
  if (code === 'manual_estimates_disabled') {
    return { title: 'Manual estimates are unavailable on your current plan.', description: null, cta: null }
  }
  // The balance could not be read: not a wall. Plain message, no CTA (and the
  // same in the Android TWA, where the credits copy would be wrong).
  if (code === 'unavailable') {
    return {
      title: "We couldn't check your account right now",
      description: 'Please try again.',
      cta: null,
    }
  }
  // Android TWA (Google Play): purchase-free mode - neutral copy, no CTA.
  if (readTwaCookieClient()) {
    return {
      title: "You're out of credits",
      description: TWA_OUT_OF_CREDITS_COPY,
      cta: null,
    }
  }
  if (code === 'out_of_credits') {
    return {
      title: "You're out of credits",
      description: 'Buy credits to continue using AI.',
      cta: 'Buy credits',
    }
  }
  return {
    title: 'Your free credits are used up',
    description: 'Subscribe to Xtimator Pro to continue using AI.',
    cta: 'Subscribe',
  }
}

export function billingBlockCopy(code: BillingBlockCode, t: UiTranslate) {
  const source = billingBlockSource(code)
  return {
    title: t(source.title),
    description: source.description ? t(source.description) : undefined,
    cta: source.cta ? t(source.cta) : null,
  }
}

export function billingBlockNoticeCopy(code: BillingBlockCode, t: UiTranslate) {
  const source = billingBlockSource(code)
  return {
    title: localizedNotice(t, source.title),
    description: source.description ? localizedNotice(t, source.description) : undefined,
    cta: source.cta ? localizedNotice(t, source.cta) : null,
  }
}

/**
 * Show the standard billing-block toast for a gated server action's `code`.
 * Returns true when `code` was a billing block (so a caller can skip its own
 * generic error toast), false otherwise.
 */
export function showBillingBlockToast(
  code: unknown,
  router: RouterLike,
  t: UiTranslate
): boolean {
  if (!isBillingBlockCode(code)) return false
  const copy = billingBlockNoticeCopy(code, t)
  toast.error(copy.title, {
    id: `billing-block-${code}`,
    description: copy.description,
    duration: 9000,
    ...(copy.cta && isBillingWallCode(code)
      ? { action: { label: copy.cta, onClick: () => billingBlockAction(code, router) } }
      : {}),
  })
  return true
}

/**
 * Credits plan 2026-11-20: what a block's CTA does. Out of credits opens the
 * buy dialog in place; the paywall goes straight to the Pro offer.
 */
export function billingBlockAction(code: BillingWallCode, router: RouterLike) {
  if (code === 'out_of_credits') {
    openBuyCredits()
    return
  }
  router.push(`${BILLING_SETTINGS_PATH}#choose-plan`)
}
