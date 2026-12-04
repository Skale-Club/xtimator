import { RefreshCw, AlertTriangle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { T } from '@/components/i18n/t'
import { AutoTopupDialogLauncher } from '@/components/billing/auto-topup-dialog'
import type { BillingCurrency } from '@/lib/billing/billing-currency'

/**
 * Phase 153 Plan 03 (CREDITUI-07) — Settings > Plans auto-top-up card.
 *
 * Server component. Rendered by the caller ONLY when
 * billing_config.autoTopupEnabled is true (the platform kill switch) — this
 * component itself does not re-check the switch, it trusts the caller's gate.
 * Renders as one row (no card chrome of its own): the billing page places it
 * inside the "Add credits" card, under the packs it buys from.
 */
export function AutoTopupCard({
  enabled,
  packAmount,
  thresholdAmount,
  paymentMethodLabel,
  lastFailed,
  packs,
  currentThresholdCredits,
  currentPackIndex,
  isOwner = true,
  currency = 'usd',
  packCredits = null,
  paused = false,
}: {
  enabled: boolean
  paused?: boolean
  /** Credits plan 2026-11-20: credits of the pack the rule buys. */
  packCredits?: number | null
  packAmount: string | null
  thresholdAmount: string | null
  paymentMethodLabel: string | null
  lastFailed: boolean
  packs: Array<{ priceCents: number; credits: number; priceCentsBrl?: number }>
  currentThresholdCredits: number | null
  currentPackIndex: number | null
  // False when the signed-in user is a company member, not the owner —
  // defaults to true so existing callers keep today's behavior.
  isOwner?: boolean
  currency?: BillingCurrency
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--primary))]/10 text-[hsl(var(--primary))]">
            <RefreshCw className="h-4 w-4" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <p className="flex items-center gap-2 text-sm font-medium">
              <T>Auto top-up</T>
              {enabled && (
                <Badge variant={paused ? 'outline' : 'brand'}><T text={paused ? 'Paused' : 'On'} /></Badge>
              )}
            </p>
            <p className="text-sm text-muted-foreground">
              {/* Credits plan 2026-11-20: the whole rule in one sentence. */}
              {paused ? (
                <T>Automatic credit purchases are paused.</T>
              ) : enabled && packAmount && thresholdAmount ? (
                packCredits ? (
                  <T
                    text={
                      paymentMethodLabel
                        ? 'When your balance drops below {threshold} credits, we buy {credits} credits ({amount}) on {card}.'
                        : 'When your balance drops below {threshold} credits, we buy {credits} credits ({amount}).'
                    }
                    values={{
                      threshold: thresholdAmount,
                      credits: packCredits.toLocaleString('en-US'),
                      amount: packAmount,
                      card: paymentMethodLabel ?? '',
                    }}
                  />
                ) : (
                  <T
                    text="We'll add {amount} when your balance drops below {threshold} credits."
                    values={{ amount: packAmount, threshold: thresholdAmount }}
                  />
                )
              ) : (
                <T>Buys credits by itself when your balance runs low, so an estimate never pauses.</T>
              )}
            </p>
          </div>
        </div>
        <div className="shrink-0">
          <AutoTopupDialogLauncher
            enabled={enabled}
            paused={paused}
            packs={packs}
            currentThresholdCredits={currentThresholdCredits}
            currentPackIndex={currentPackIndex}
            hasPaymentMethod={!!paymentMethodLabel}
            cardLabel={paymentMethodLabel}
            isOwner={isOwner}
            currency={currency}
          />
        </div>
      </div>
      {lastFailed && !paused && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle className="line-clamp-none"><T>Auto-top-up failed &mdash; update your payment method to keep it active.</T></AlertTitle>
        </Alert>
      )}
    </div>
  )
}
