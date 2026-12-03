'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useTranslation } from '@/lib/i18n/use-translation'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import { PhoneInput } from '@/components/ui/phone-input'
import { SettingsSaveBar } from '@/components/settings/settings-ui'
import { Label } from '@/components/ui/label'
import { toast } from 'sonner'
import { saveTwilioFromPhone } from './actions'

interface TwilioFromPhoneFormProps {
  current: string
}

export function TwilioFromPhoneForm({ current }: TwilioFromPhoneFormProps) {
  const { t } = useTranslation()
  const [value, setValue] = useState(current)
  const [saved, setSaved] = useState(current)
  const [isPending, startTransition] = useTransition()
  const dirty = value !== saved

  function handleSave() {
    startTransition(async () => {
      const result = await saveTwilioFromPhone(value)
      if (!result.ok) {
        toast.error(localizedNotice(t, pickUiError(result.message, ['Phone must be in E.164 format (e.g. +15551234567)'], 'Something went wrong. Please try again.')))
      } else {
        setSaved(value)
        toast.success(localizedNotice(t, 'Twilio from phone saved.'))
      }
    })
  }

  return (
    <div className="rounded-lg border border-border bg-card/40 p-4 md:p-6 space-y-4">
      <div>
        <h3 className="text-sm font-semibold"><T text={"Outbound Phone Number"} /></h3>
        <p className="text-sm text-muted-foreground mt-1">
          <T text={"The Twilio number SMS messages are sent from. Must be in E.164 format (e.g."} />{' '}
          <code className="font-mono text-xs">+15551234567</code>).
        </p>
      </div>
      <div className="grid gap-2 max-w-sm">
        <div className="grid gap-2">
          <Label htmlFor="twilio-from-phone"><T text={"From phone"} /></Label>
          <PhoneInput
            id="twilio-from-phone"
            value={value}
            onChange={(formatted) => {
              // saveTwilioFromPhone expects E.164 — strip mask chars
              setValue(formatted.replace(/[^\d+]/g, ''))
            }}
            placeholder="+15551234567"
            disabled={isPending}
          />
        </div>
      </div>
      <SettingsSaveBar dirty={dirty} pending={isPending} onDiscard={() => setValue(saved)} onSave={handleSave} />
    </div>
  )
}
