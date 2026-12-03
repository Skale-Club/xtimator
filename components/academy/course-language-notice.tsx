'use client'

import { useAppLanguage } from '@/lib/i18n/language-context'
import { useAppTranslation } from '@/lib/i18n/use-translation'
import type { AcademyLanguage } from '@/lib/academy/language'

const COURSE_LANGUAGE_COPY = {
  en: 'This course is presented in English.',
  pt: 'This course is presented in Portuguese.',
  es: 'This course is presented in Spanish.',
} as const

/** Editorial fallback is explicit; course bodies are never UI-translated. */
export function CourseLanguageNotice({ language }: { language: AcademyLanguage }) {
  const appLanguage = useAppLanguage()
  const { t } = useAppTranslation()
  if (language === appLanguage) return null
  return <p className="text-xs text-muted-foreground" lang={appLanguage}>{t(COURSE_LANGUAGE_COPY[language])}</p>
}
