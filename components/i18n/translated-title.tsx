'use client'

import type { ReactNode } from 'react'
import type { TranslationValues } from '@/lib/i18n/translator'
import { useTranslation } from '@/lib/i18n/use-translation'

export function TranslatedTitle({ source, values, className, children }: {
  source: string
  values?: TranslationValues
  className?: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  return <span className={className} title={t(source, values)}>{children}</span>
}
