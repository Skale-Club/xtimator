'use client'

import { useAppLanguage } from './language-context'
import { createTranslator, type TranslationLanguage, type TranslationValues, type UiTranslate } from './translator'

type NoticeValues = TranslationValues | ((translate: UiTranslate) => TranslationValues)

function NoticeCopy({ source, values, locale, documentScope }: {
  source: string
  values?: NoticeValues
  locale: TranslationLanguage
  documentScope: boolean
}) {
  const appLanguage = useAppLanguage()
  const { t } = createTranslator(documentScope ? locale : appLanguage, documentScope ? 'document' : 'app')
  return <>{t(source, typeof values === 'function' ? values(t) : values)}</>
}

/**
 * Keep the message descriptor until the toast renders. Existing app notices,
 * and operations completing after a language switch, follow the current UI.
 * Public document notices deliberately retain the recipient's document locale.
 */
export function localizedNotice(t: UiTranslate, source: string, values?: NoticeValues) {
  // Simple translator adapters used by embedders/tests retain their contract.
  if (!t.locale) return t(source, typeof values === 'function' ? values(t) : values)
  return <NoticeCopy source={source} values={values} locale={t.locale} documentScope={t.scope === 'document'} />
}
