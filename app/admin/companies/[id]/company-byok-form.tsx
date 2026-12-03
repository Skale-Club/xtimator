'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { setByokConfig } from '../actions'

type Props = {
  companyId: string
  byokEnabled: boolean
  keyLast4: string | null
}

/**
 * Billing v2 BYOK — super-admin control (the hidden "street-sale" plan).
 * Paste a company's own OpenRouter key to enable; disable to bill normally.
 * The key is write-only: once saved, only the last-4 hint is ever shown.
 */
export function CompanyByokForm({ companyId, byokEnabled, keyLast4 }: Props) {
  const { t } = useTranslation()
  const [value, setValue] = useState('')
  const [pending, startTransition] = useTransition()

  function save() {
    if (value.trim().length < 20) {
      toast.error(localizedNotice(t, 'Paste the full OpenRouter API key (sk-or-…).'))
      return
    }
    startTransition(async () => {
      const result = await setByokConfig(companyId, value.trim())
      if (result.ok) {
        toast.success(localizedNotice(t, 'BYOK enabled'))
        setValue('')
      } else {
        toast.error(localizedNotice(t, pickUiError(result.message, ['companyId is required', 'That does not look like a valid OpenRouter API key.'], 'Something went wrong. Please try again.')))
      }
    })
  }

  function disable() {
    startTransition(async () => {
      const result = await setByokConfig(companyId, null)
      if (result.ok) toast.success(localizedNotice(t, 'BYOK disabled'))
      else toast.error(localizedNotice(t, pickUiError(result.message, ['companyId is required', 'That does not look like a valid OpenRouter API key.'], 'Something went wrong. Please try again.')))
    })
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {byokEnabled
          ? `BYOK is ON (key …${keyLast4 ?? '????'}) — this company runs on its own OpenRouter key and spends no platform credits.`
          : <T text={'BYOK is OFF — this company bills platform credits normally. Paste its own OpenRouter key to enable.'} />}
      </p>
      <div className="flex items-center gap-3">
        <Input
          type="password"
          placeholder={byokEnabled ? t('Paste a new key to rotate…') : 'sk-or-…'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={pending}
          className="w-72 font-mono"
          autoComplete="off"
        />
        <Button type="button" size="sm" disabled={pending || value.trim() === ''} onClick={save}>
          {pending ? <T text={'Saving…'} /> : byokEnabled ? <T text={'Rotate key'} /> : <T text={'Enable BYOK'} />}
        </Button>
        {byokEnabled && (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={disable}>
            <T text={"Disable BYOK"} />
          </Button>
        )}
      </div>
    </div>
  )
}
