'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { useTranslation } from '@/lib/i18n/use-translation'
import { BILLING_SESSION_ERRORS, pickUiError } from '@/lib/i18n/ui-error-message'
import { useIsTwa } from '@/components/pwa/twa-provider'

export function ManageSubscriptionButton({
  isOwner = true,
  label = 'Manage Subscription',
  variant = 'outline',
}: {
  isOwner?: boolean
  /** Button text (a translation key); the portal is the same either way. */
  label?: string
  variant?: 'outline' | 'default'
}) {
  const { t } = useTranslation()
  const isTwa = useIsTwa()
  const [loading, setLoading] = useState(false)

  async function handleManage() {
    setLoading(true)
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
      setLoading(false)
    }
  }

  // Android TWA (Google Play): purchase-free mode - never render a purchase control.
  if (isTwa) return null

  return (
    <div className="flex flex-col items-start gap-1">
      <Button onClick={handleManage} disabled={loading || !isOwner} variant={variant}>
        {loading ? t('Opening portal...') : t(label)}
      </Button>
      {!isOwner && (
        <p className="text-xs text-muted-foreground">{t('Only the company owner can manage billing.')}</p>
      )}
    </div>
  )
}
