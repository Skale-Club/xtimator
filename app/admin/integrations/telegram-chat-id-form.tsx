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
import { saveTelegramChatId, saveTelegramLeadsChatId, sendTelegramTestAlert } from './actions'
import { TestButton } from './test-button'

interface TelegramChatIdFormProps {
  current: string
}

export function TelegramChatIdForm({ current }: TelegramChatIdFormProps) {
  const { t } = useTranslation()
  const [value, setValue] = useState(current)
  const [saved, setSaved] = useState(current)
  const [isPending, startTransition] = useTransition()
  const dirty = value !== saved

  function handleSave() {
    startTransition(async () => {
      const result = await saveTelegramChatId(value)
      if (!result.ok) {
        toast.error(localizedNotice(t, pickUiError(result.message, ['Chat ID must be a numeric Telegram chat id (e.g. 123456789 or -1001234567890).'], 'Something went wrong. Please try again.')))
      } else {
        setSaved(value)
        toast.success(localizedNotice(t, 'Telegram chat ID saved.'))
      }
    })
  }

  return (
    <div className="rounded-lg border border-border bg-card/40 p-4 md:p-6 space-y-4">
      <div>
        <h3 className="text-sm font-semibold"><T text={"Alert Destination (chat_id)"} /></h3>
        <p className="text-sm text-muted-foreground mt-1">
          <T text={"The Telegram chat that receives ops alerts. Message your bot once, then read the numeric id from"} /> <code className="font-mono text-xs">getUpdates</code>. Groups use a
          negative id.
        </p>
      </div>
      <div className="grid gap-2 max-w-sm">
        <div className="grid gap-2">
          <Label htmlFor="telegram-chat-id"><T text={"Chat ID"} /></Label>
          <Input
            id="telegram-chat-id"
            value={value}
            onChange={(e) => setValue(e.target.value.replace(/[^\d-]/g, ''))}
            placeholder="123456789"
            disabled={isPending}
          />
        </div>
      </div>
      <div>
        <TestButton onRun={() => sendTelegramTestAlert()} />
      </div>
      <SettingsSaveBar dirty={dirty} pending={isPending} onDiscard={() => setValue(saved)} onSave={handleSave} />
    </div>
  )
}

interface TelegramLeadsChatIdFormProps {
  current: string
}

/** The Xtimator | Leads group: sign-up notices go only here, never to the ops chat. */
export function TelegramLeadsChatIdForm({ current }: TelegramLeadsChatIdFormProps) {
  const { t } = useTranslation()
  const [value, setValue] = useState(current)
  const [saved, setSaved] = useState(current)
  const [isPending, startTransition] = useTransition()
  const dirty = value !== saved

  function handleSave() {
    startTransition(async () => {
      const result = await saveTelegramLeadsChatId(value)
      if (!result.ok) {
        toast.error(localizedNotice(t, pickUiError(result.message, ['Leads chat ID must be a Telegram group id, which is negative (e.g. -1001234567890).', 'The Leads group must be different from the ops alert chat.'], 'Something went wrong. Please try again.')))
      } else {
        setSaved(value)
        toast.success(localizedNotice(t, 'Leads group saved.'))
      }
    })
  }

  return (
    <div className="rounded-lg border border-border bg-card/40 p-4 md:p-6 space-y-4">
      <div>
        <h3 className="text-sm font-semibold"><T text={"Leads Group (leads_chat_id)"} /></h3>
        <p className="text-sm text-muted-foreground mt-1">
          <T text={"The Telegram group that receives new sign-up notices. It must be a group (negative id) different from the alert chat above. Empty turns sign-up notices off; they never go to the alert chat."} />
        </p>
      </div>
      <div className="grid gap-2 max-w-sm">
        <Label htmlFor="telegram-leads-chat-id"><T text={"Leads chat ID"} /></Label>
        <Input
          id="telegram-leads-chat-id"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/[^\d-]/g, ''))}
          placeholder="-1001234567890"
          disabled={isPending}
        />
      </div>
      <SettingsSaveBar dirty={dirty} pending={isPending} onDiscard={() => setValue(saved)} onSave={handleSave} />
    </div>
  )
}
