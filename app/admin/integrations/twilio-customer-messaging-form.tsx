'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useTranslation } from '@/lib/i18n/use-translation'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import { Input } from '@/components/ui/input'
import { SettingsSaveBar } from '@/components/settings/settings-ui'
import { Label } from '@/components/ui/label'
import { toast } from 'sonner'
import { saveTwilioCustomerMessagingServiceSid } from './actions'

interface TwilioCustomerMessagingFormProps {
  current: string
}

export function TwilioCustomerMessagingForm({ current }: TwilioCustomerMessagingFormProps) {
  const { t } = useTranslation()
  const [value, setValue] = useState(current)
  const [saved, setSaved] = useState(current)
  const [isPending, startTransition] = useTransition()
  const dirty = value !== saved

  function handleSave() {
    startTransition(async () => {
      const result = await saveTwilioCustomerMessagingServiceSid(value)
      if (!result.ok) {
        toast.error(localizedNotice(t, pickUiError(result.message, ['Must be a Twilio Messaging Service SID (starts with MG, 34 characters).'], 'Something went wrong. Please try again.')))
      } else {
        setSaved(value)
        toast.success(localizedNotice(t, 'Customer Messaging Service saved.'))
      }
    })
  }

  return (
    <div className="rounded-lg border border-border bg-card/40 p-4 md:p-6 space-y-4">
      <div>
        <h3 className="text-sm font-semibold"><T text={"Customer Messaging Service"} /></h3>
        <p className="text-sm text-muted-foreground mt-1">
          <T text={"Dedicated Twilio Messaging Service used ONLY for end-customer SMS — kept separate from the shared owner-notification number above so end-customer traffic can never affect the number's shared reputation. Leave blank to disable end-customer SMS entirely (no fallback to the number above)."} />
        </p>
      </div>
      <div className="grid gap-2 max-w-sm">
        <div className="grid gap-2">
          <Label htmlFor="twilio-customer-messaging-service-sid"><T text={"Messaging Service SID"} /></Label>
          <Input
            id="twilio-customer-messaging-service-sid"
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value.trim())}
            placeholder="MG…"
            disabled={isPending}
          />
        </div>
      </div>
      <SettingsSaveBar dirty={dirty} pending={isPending} onDiscard={() => setValue(saved)} onSave={handleSave} />
    </div>
  )
}
