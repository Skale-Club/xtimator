'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import { Textarea } from '@/components/ui/textarea'
import { SettingsSaveBar } from '@/components/settings/settings-ui'
import { Label } from '@/components/ui/label'
import { toast } from 'sonner'
import { saveWhatsAppSystemPrompt } from './actions'

interface WhatsAppSystemPromptFormProps {
  currentPrompt: string
}

const MAX = 4000

export function WhatsAppSystemPromptForm({
  currentPrompt,
}: WhatsAppSystemPromptFormProps) {
  const { t } = useTranslation()
  const [prompt, setPrompt] = useState(currentPrompt)
  const [saved, setSaved] = useState(currentPrompt)
  const [isPending, startTransition] = useTransition()
  const dirty = prompt !== saved

  function handleSave() {
    startTransition(async () => {
      const result = await saveWhatsAppSystemPrompt(prompt)
      if (!result.ok) {
        toast.error(localizedNotice(t, pickUiError(result.message, ['System prompt must be 4000 characters or fewer.'], 'Something went wrong. Please try again.')))
      } else {
        setSaved(prompt)
        toast.success(localizedNotice(t, 'WhatsApp system prompt saved.'))
      }
    })
  }

  return (
    <div className="rounded-lg border border-border bg-card/40 p-4 md:p-6 space-y-4">
      <div>
        <h3 className="text-sm font-semibold"><T text={"WhatsApp System Prompt"} /></h3>
        <p className="text-sm text-muted-foreground mt-1">
          <T text={"This text is appended to the estimate generation prompt ONLY for estimates generated via WhatsApp. The base currency, language, price-book, and security rules still apply."} />
        </p>
      </div>
      <div className="grid gap-2 max-w-2xl">
        <Label htmlFor="wa-system-prompt"><T text={"Additional instructions"} /></Label>
        <Textarea
          id="wa-system-prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          maxLength={MAX}
          rows={8}
          disabled={isPending}
          placeholder={t('e.g. Always include a 1-year workmanship warranty line and keep section titles short.')}
        />
        <p className="text-xs text-muted-foreground">
          {prompt.length} / {MAX}
        </p>
      </div>
      <SettingsSaveBar
        dirty={dirty}
        pending={isPending}
        onDiscard={() => setPrompt(saved)}
        onSave={handleSave}
      />
    </div>
  )
}
