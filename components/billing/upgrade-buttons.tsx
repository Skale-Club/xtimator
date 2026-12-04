'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { useTranslation } from '@/lib/i18n/use-translation'
import { useIsTwa } from '@/components/pwa/twa-provider'
import { CheckoutSwitch, showCheckoutFailure } from './checkout-switch'
import type { OutstandingCheckout } from '@/lib/billing/subscription-checkout'

export function UpgradeButtons({ canPurchase = true }: { canPurchase?: boolean }) {
  const { t } = useTranslation()
  const isTwa = useIsTwa()
  const [loading, setLoading] = useState(false)
  const [outstanding, setOutstanding] = useState<OutstandingCheckout | null>(null)

  async function handleUpgrade(replaceOperationId?: string) {
    setLoading(true)
    try {
      const res = await fetch('/api/billing/create-checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: 'pro', billingInterval: 'month', replaceOperationId }),
      })
      const data = await res.json()
      if (res.status === 409 && data.code === 'checkout_conflict' && data.outstanding) {
        setOutstanding(data.outstanding)
        return
      }
      setOutstanding(null)
      if (!res.ok || !data.url) {
        showCheckoutFailure(t, data)
        return
      }
      window.location.href = data.url
    } catch {
      toast.error(localizedNotice(t, 'Could not start checkout. Please try again.'))
    } finally {
      setLoading(false)
    }
  }

  // Android TWA (Google Play): purchase-free mode - never render a purchase control.
  if (isTwa || !canPurchase) return null

  return (
    <div className="flex flex-col gap-2">
      {outstanding && (
        <CheckoutSwitch
          outstanding={outstanding}
          nextInterval="month"
          disabled={loading}
          onConfirm={() => handleUpgrade(outstanding.operationId)}
          onDismiss={() => setOutstanding(null)}
        />
      )}
      <Button
        onClick={() => handleUpgrade()}
        disabled={loading}
      >
        {loading ? t('Redirecting...') : t('Upgrade to Pro')}
      </Button>
    </div>
  )
}
