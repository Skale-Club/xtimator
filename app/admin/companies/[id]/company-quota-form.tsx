'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SettingsSaveBar } from '@/components/settings/settings-ui'
import { setDemoEstimateQuota } from '../actions'

type Props = {
  companyId: string
  initialQuota: number | null
}

export function CompanyQuotaForm({ companyId, initialQuota }: Props) {
  const { t } = useTranslation()
  const [saved, setSaved] = useState(initialQuota !== null ? String(initialQuota) : '')
  const [value, setValue] = useState(saved)
  const [pending, startTransition] = useTransition()
  const dirty = value.trim() !== saved.trim()

  function save() {
    const parsed = value.trim() === '' ? null : parseInt(value.trim(), 10)
    if (value.trim() !== '' && (isNaN(parsed!) || parsed! < 0)) {
      toast.error(localizedNotice(t, 'Enter a non-negative integer, or leave blank to remove the limit.'))
      return
    }

    startTransition(async () => {
      const result = await setDemoEstimateQuota(companyId, parsed ?? null)
      if (result.ok) {
        setSaved(value.trim())
        toast.success(localizedNotice(t, 'Saved'))
      } else {
        toast.error(localizedNotice(t, pickUiError(result.message, ['companyId is required', 'Quota must be a non-negative integer or null'], 'Something went wrong. Please try again.')))
        setValue(saved)
      }
    })
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-3">
      <Input
        type="number"
        min={0}
        placeholder={t('Unlimited')}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        disabled={pending}
        className="w-32 font-mono"
      />
      {value !== '' && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => {
            setValue('')
            startTransition(async () => {
              const result = await setDemoEstimateQuota(companyId, null)
              if (result.ok) {
                setSaved('')
                toast.success(localizedNotice(t, 'Quota removed'))
              }
              else toast.error(localizedNotice(t, pickUiError(result.message, ['companyId is required', 'Quota must be a non-negative integer or null'], 'Something went wrong. Please try again.')))
            })
          }}
        >
          <T text={"Remove limit"} />
        </Button>
      )}
      </div>
      <SettingsSaveBar dirty={dirty} pending={pending} onDiscard={() => setValue(saved)} onSave={save} />
    </div>
  )
}
