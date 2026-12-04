'use client'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import type { OutstandingCheckout } from '@/lib/billing/subscription-checkout'
import { useTranslation } from '@/lib/i18n/use-translation'
import { localizedNotice } from '@/lib/i18n/localized-notice'
import { BILLING_SESSION_ERRORS, pickUiError } from '@/lib/i18n/ui-error-message'
import type { UiTranslate } from '@/lib/i18n/translator'
import { toast } from 'sonner'

export function showCheckoutFailure(t: UiTranslate, data: { code?: string; error?: unknown } | null) {
  const message = pickUiError(data?.error, BILLING_SESSION_ERRORS, 'Could not start checkout. Please try again.')
  if (data?.code === 'checkout_pending' && message === 'Your previous checkout needs verification. Please contact support.') {
    toast.error(localizedNotice(t, message), {
      action: {
        label: localizedNotice(t, 'Contact support'),
        onClick: () => { window.location.href = 'mailto:support@xtimator.com' },
      },
    })
  } else if (data?.code === 'checkout_confirming' || data?.code === 'subscription_exists') {
    toast.error(localizedNotice(t, message), {
      action: {
        label: localizedNotice(t, 'View billing'),
        onClick: () => { window.location.href = '/settings/billing' },
      },
    })
  } else {
    toast.error(localizedNotice(t, message))
  }
}

export function CheckoutSwitch({
  outstanding,
  nextInterval,
  disabled,
  onConfirm,
  onDismiss,
}: {
  outstanding: OutstandingCheckout
  nextInterval: 'month' | 'year'
  disabled: boolean
  onConfirm: () => void
  onDismiss: () => void
}) {
  const { t, language } = useTranslation()
  const locale = language === 'pt' ? 'pt-BR' : language === 'es' ? 'es-MX' : 'en-US'
  const currency = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: outstanding.currency,
  })
  const fractionDigits = currency.resolvedOptions().maximumFractionDigits ?? 2
  const amount = currency.format(outstanding.amountDue / 10 ** fractionDigits)

  return (
    <Alert>
      <AlertTitle>{t('You already have an open checkout')}</AlertTitle>
      <AlertDescription>
        <p>{t('Due today in your open checkout: {amount}', { amount })}</p>
        <p>{outstanding.interval === 'year' ? t('Billed annually') : t('Billed monthly')}</p>
        <p>{t('Switching will close your previous checkout link.')}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={onConfirm} disabled={disabled}>
            {nextInterval === outstanding.interval
              ? t('Switch to selected price')
              : nextInterval === 'year' ? t('Switch to annual') : t('Switch to monthly')}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onDismiss} disabled={disabled}>
            {t('Keep previous checkout')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  )
}
