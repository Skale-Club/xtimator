'use client'

import { useLanguage, type Language } from '@/lib/i18n/language-context'
import { uiErrorMessage, validationMessage } from '@/lib/i18n/validation-message'

/** Localizes both source messages and already-localized schema/action errors. */
export function LocalizedError({ message, field = false, type, language }: {
  message: string | undefined | null
  field?: boolean
  type?: string
  language?: Language
}) {
  const { language: contextualLanguage } = useLanguage()
  if (!message) return null
  const locale = language ?? contextualLanguage
  return <>{field ? validationMessage(message, type, locale) : uiErrorMessage(message, locale)}</>
}
