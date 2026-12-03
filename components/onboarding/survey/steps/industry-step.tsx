'use client'

import { IndustryOptions } from '@/components/onboarding/industry-options'
import { BookOpen } from 'lucide-react'
import { useId } from 'react'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/i18n/use-translation'
import type { OnboardingValues } from '@/lib/schemas/onboarding'

interface Props {
  values: OnboardingValues
  setValue: <K extends keyof OnboardingValues>(k: K, v: OnboardingValues[K]) => void
}

export function IndustryStep({ values, setValue }: Props) {
  const { t } = useTranslation()
  const descriptionId = useId()
  return (
    <div className="space-y-4">
      <IndustryOptions
        value={values.industries}
        customValues={values.customIndustries}
        onChange={(ids) => setValue('industries', ids)}
        onCustomChange={(customs) => setValue('customIndustries', customs)}
      />

      <button
        type="button"
        role="switch"
        aria-checked={values.prefillPriceBook}
        aria-label={t('Start with suggested prices.')}
        aria-describedby={descriptionId}
        onClick={() => setValue('prefillPriceBook', !values.prefillPriceBook)}
        className={cn(
          'flex min-h-20 w-full cursor-pointer items-center gap-3 rounded-2xl border p-4 text-left shadow-xs transition-[background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          values.prefillPriceBook ? 'border-primary/40 bg-primary/5' : 'border-border bg-background/60 hover:border-primary/30 hover:bg-muted/30',
        )}
      >
        <span aria-hidden className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl transition-colors', values.prefillPriceBook ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
          <BookOpen className="size-5" />
        </span>
        <span className="min-w-0 flex-1 space-y-1 text-sm">
          <span className="block font-medium leading-snug text-foreground">
            {t('Start with suggested prices.')}
          </span>
          <span id={descriptionId} className="block text-xs leading-relaxed text-muted-foreground">
            {t('US reference prices.')}
          </span>
        </span>
        <span aria-hidden className={cn('flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors', values.prefillPriceBook ? 'bg-primary' : 'bg-muted-foreground/35')}>
          <span className={cn('size-5 rounded-full bg-white shadow-sm motion-safe:transition-transform', values.prefillPriceBook && 'translate-x-5')} />
        </span>
      </button>
    </div>
  )
}
