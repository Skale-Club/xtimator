'use client'

import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslation } from '@/lib/i18n/use-translation'
import { localizedNotice } from '@/lib/i18n/localized-notice'
import type { SaasSalesConfig, SaasSalesMode } from '@/lib/billing/saas-sales-shared'
import { saveSaasSalesConfig } from './saas-sales-actions'

export function SaasSalesForm({ current }: { current: SaasSalesConfig }) {
  const { t } = useTranslation()
  const [mode, setMode] = useState(current.mode)
  const [companyList, setCompanyList] = useState(current.pilotCompanyIds.join('\n'))
  const [pending, startTransition] = useTransition()
  const [saved, setSaved] = useState({ mode, companyList })
  const dirty = saved.mode !== mode || saved.companyList !== companyList

  function save() {
    startTransition(async () => {
      try {
        const result = await saveSaasSalesConfig({ mode, pilotCompanyIds: companyList.split(/[,\s]+/).filter(Boolean) })
        if (!result.ok) {
          toast.error(localizedNotice(t, result.message))
          return
        }
        setSaved({ mode, companyList })
        toast.success(localizedNotice(t, result.message))
      } catch {
        toast.error(localizedNotice(t, 'Could not save the sales settings. Please try again.'))
      }
    })
  }

  return (
    <form onSubmit={(event) => { event.preventDefault(); save() }}>
      <fieldset disabled={pending} className="space-y-4 rounded-lg border border-border bg-card/40 p-4 md:p-6">
        <legend className="text-sm font-semibold">{t('Xtimator sales')}</legend>
        <label className="grid max-w-sm gap-2 text-sm font-medium">
          {t('Sales mode')}
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as SaasSalesMode)}
            className="rounded-md border bg-background px-3 py-2"
          >
            <option value="closed">{t('Closed')}</option>
            <option value="pilot">{t('Pilot companies only')}</option>
            <option value="open">{t('Open to eligible companies')}</option>
          </select>
        </label>
        <p className="text-sm text-muted-foreground">
          {t('Controls new subscriptions, plan changes and credit purchases. Existing subscriptions can renew.')}
        </p>
        <label className="grid max-w-lg gap-2 text-sm font-medium">
          {t('Pilot company IDs')}
          <Textarea
            value={companyList}
            onChange={(event) => setCompanyList(event.target.value)}
            rows={4}
            className="font-mono"
            placeholder={t('Enter one company ID per line')}
          />
        </label>
        <Button type="submit" disabled={!dirty}>{t('Save sales settings')}</Button>
      </fieldset>
    </form>
  )
}
