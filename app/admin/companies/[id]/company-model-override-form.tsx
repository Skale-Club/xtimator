'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { OpenRouterModelSelector } from '@/components/admin/openrouter-model-selector'
import { setCompanyModelOverride } from '../actions'

type Props = {
  companyId: string
  initialModel: string | null
}

export function CompanyModelOverrideForm({ companyId, initialModel }: Props) {
  const { t } = useTranslation()
  const [model, setModel] = useState<string | null>(initialModel)
  const [pending, startTransition] = useTransition()

  function persist(next: string | null) {
    setModel(next)
    startTransition(async () => {
      const result = await setCompanyModelOverride(companyId, next)
      if (result.ok) {
        toast.success(localizedNotice(t, 'Saved'))
      } else {
        toast.error(localizedNotice(t, pickUiError(result.message, [
          'companyId is required',
          'Invalid model id format',
          'Only Claude Sonnet or Opus models are allowed (e.g. anthropic/claude-sonnet-5.5).',
        ], 'Something went wrong. Please try again.')))
        setModel(initialModel)
      }
    })
  }

  return (
    <div className="space-y-3">
      <OpenRouterModelSelector
        value={model}
        onSelect={(id) => persist(id || null)}
        disabled={pending}
        allowClear
        placeholder={t('Select a model to pin this company…')}
      />
      {model && (
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground font-mono">{model}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => persist(null)}
          >
            <T text={"Clear override"} />
          </Button>
        </div>
      )}
    </div>
  )
}
