'use client'

import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import type { PlanFeatures } from '@/lib/billing/plan-features'
import { useTranslation } from '@/lib/i18n/use-translation'
import { localizedNotice } from '@/lib/i18n/localized-notice'
import { savePlanFeatures } from './plan-features-actions'

const PLANS = [
  ['free', 'Free'],
  ['trial', 'Trial'],
  ['pro', 'Pro'],
  ['business', 'Business'],
] as const

const CAPABILITIES = [
  ['manualEstimates', 'Manual estimates'],
  ['mcp', 'MCP connector'],
  ['jobPhotos', 'Job photos'],
  ['whatsapp', 'WhatsApp assistant'],
] as const

export function PlanFeaturesForm({ current }: { current: PlanFeatures }) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(current)
  const [saved, setSaved] = useState(current)
  const [pending, startTransition] = useTransition()
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)

  function save() {
    startTransition(async () => {
      try {
        if (await savePlanFeatures(draft)) {
          setSaved(draft)
          toast.success(localizedNotice(t, 'Plan access saved.'))
          return
        }
      } catch {
        // The form keeps the draft available for a retry.
      }
      toast.error(localizedNotice(t, 'Could not save plan access. Please try again.'))
    })
  }

  return (
    <form onSubmit={(event) => { event.preventDefault(); save() }}>
      <fieldset disabled={pending} className="space-y-4 rounded-lg border border-border bg-card/40 p-4 md:p-6">
        <legend className="text-sm font-semibold">{t('Plan access')}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {PLANS.map(([plan, label]) => (
            <fieldset key={plan} className="space-y-1 rounded-md border px-3 pb-2">
              <legend className="px-1 text-sm font-semibold">{t(label)}</legend>
              {CAPABILITIES.map(([feature, featureLabel]) => (
                <label key={feature} className="flex min-h-10 items-center justify-between gap-4 text-sm">
                  {t(featureLabel)}
                  <Switch
                    disabled={pending}
                    checked={draft[plan][feature]}
                    onCheckedChange={(allowed) => setDraft((previous) => ({
                      ...previous,
                      [plan]: { ...previous[plan], [feature]: allowed },
                    }))}
                  />
                </label>
              ))}
              <label className="flex min-h-10 items-center justify-between gap-4 text-sm">
                {t('Photo storage (MB)')}
                <Input type="number" required min={0} max={50000} step={1}
                  className="w-28"
                  value={draft[plan].photoStorageBytes / 1_000_000}
                  onChange={(event) => {
                    const photoStorageBytes = Number(event.target.value) * 1_000_000
                    setDraft((previous) => ({ ...previous, [plan]: { ...previous[plan], photoStorageBytes } }))
                  }}
                />
              </label>
            </fieldset>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1.5 text-sm">
            {t('Trial photos per estimate')}
            <Input type="number" required min={1} max={20} value={draft.trialPhotosPerProject}
              onChange={(event) => setDraft({ ...draft, trialPhotosPerProject: Number(event.target.value) })}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            {t('Longest photo side (px)')}
            <Input type="number" required min={800} max={4000} value={draft.photoMaxEdge}
              onChange={(event) => setDraft({ ...draft, photoMaxEdge: Number(event.target.value) })}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            {t('Stored photo limit (KB)')}
            <Input type="number" required min={100} max={2000} value={draft.photoMaxBytes / 1000}
              onChange={(event) => setDraft({ ...draft, photoMaxBytes: Number(event.target.value) * 1000 })}
            />
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex min-h-10 items-center justify-between gap-4 text-sm">
            {t('Charge credits per delivered WhatsApp reply')}
            <Switch checked={draft.whatsappCreditMetering} disabled={pending}
              onCheckedChange={(whatsappCreditMetering) => setDraft((previous) => ({ ...previous, whatsappCreditMetering }))}
            />
          </label>
          <label className="flex min-h-10 items-center justify-between gap-4 text-sm">
            {t('Credits per WhatsApp reply')}
            <Input type="number" required min={1} max={100} className="w-28" value={draft.whatsappMessageCredits}
              onChange={(event) => {
                const whatsappMessageCredits = Number(event.target.value)
                setDraft((previous) => ({ ...previous, whatsappMessageCredits }))
              }}
            />
          </label>
        </div>
        <Button type="submit" disabled={!dirty || pending}>{t('Save plan access')}</Button>
      </fieldset>
    </form>
  )
}
