'use client'

import { useMemo } from 'react'
import { useAppLanguage, useLanguage } from './language-context'
import { createTranslator } from './translator'

/** UI copy ships with the app. Rendering never fetches or reads browser caches. */
export function useTranslation() {
  const { language, scope = 'app' } = useLanguage()
  return useMemo(() => createTranslator(language, scope), [language, scope])
}

/** Operator controls keep the app language inside a document-language scope. */
export function useAppTranslation() {
  const language = useAppLanguage()
  return useMemo(() => createTranslator(language), [language])
}
