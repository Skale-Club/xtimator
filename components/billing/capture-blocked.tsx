'use client'

import Link from 'next/link'
import { CreditCard } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useParams, useRouter } from 'next/navigation'
import { BuyCreditsInline } from '@/components/billing/buy-credits'
import { useTranslation } from '@/lib/i18n/use-translation'
import { BILLING_SETTINGS_PATH, type BillingWallCode } from '@/lib/billing/block-codes'
import { useIsTwa } from '@/components/pwa/twa-provider'
import { TWA_OUT_OF_CREDITS_COPY } from '@/lib/pwa/twa-signal'

/**
 * Full-screen credit notice for the AI capture routes.
 */
export function CaptureBlocked({
  state,
  priceLabel,
  manualEstimates = false,
}: {
  state: BillingWallCode
  priceLabel: string
  manualEstimates?: boolean
}) {
  const { t } = useTranslation()
  const paywalled = state === 'paywalled'
  const isTwa = useIsTwa()

  if (isTwa) {
    return (
      <div
        data-testid="capture-blocked"
        data-state={state}
        data-twa="true"
        className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center"
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary">
          <CreditCard className="h-7 w-7" />
        </div>
        <div className="max-w-sm space-y-2">
          <h1 className="text-xl font-semibold">{t("You're out of credits")}</h1>
          <p className="text-sm text-muted-foreground">{t(TWA_OUT_OF_CREDITS_COPY)}</p>
        </div>
        {manualEstimates && <ManualEstimateLink />}
        <Link href="/dashboard" className="text-sm text-muted-foreground underline underline-offset-2">
          {t('Back to dashboard')}
        </Link>
      </div>
    )
  }

  return (
    <div
      data-testid="capture-blocked"
      data-state={state}
      className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center"
    >
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary">
        <CreditCard className="h-7 w-7" />
      </div>
      <div className="max-w-sm space-y-2">
        <h1 className="text-xl font-semibold">
          {paywalled ? t('Your free credits are used up') : t("You're out of credits")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {paywalled
            ? t('Subscribe to Xtimator Pro — {price}/mo to continue using AI.').replace(
                '{price}',
                priceLabel
              )
            : t('Buy credits to continue using AI.')}
        </p>
      </div>
      <div className="flex w-full max-w-sm flex-col items-center gap-2">
        {manualEstimates && <ManualEstimateLink />}
        {paywalled ? (
          <Button asChild size="lg">
            <Link href={`${BILLING_SETTINGS_PATH}#choose-plan`}>{t('Subscribe')}</Link>
          </Button>
        ) : (
          // Credits plan 2026-11-20: buy right here; the refresh after a buy
          // re-runs the (capture) layout gate and the recorder appears.
          <CaptureBuyInline />
        )}
        <Link href="/dashboard" className="text-sm text-muted-foreground underline underline-offset-2">
          {t('Back to dashboard')}
        </Link>
      </div>
    </div>
  )
}

function ManualEstimateLink() {
  const { id } = useParams<{ id: string }>()
  const { t } = useTranslation()
  return (
    <Button asChild size="lg">
      <Link href={`/projects/${encodeURIComponent(id)}?tab=estimate`}>{t('Edit manually')}</Link>
    </Button>
  )
}

/** Its own component so the router is only needed where a buy can happen. */
function CaptureBuyInline() {
  const router = useRouter()
  return <BuyCreditsInline onPurchased={() => router.refresh()} />
}
