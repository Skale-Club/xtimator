import { staticDict } from './translations'

export type TranslationLanguage = 'en' | 'pt' | 'es'
export type TranslationValues = Readonly<Record<string, string | number>>
export type TranslationScope = 'app' | 'document'
export type UiTranslate = ((source: string, values?: TranslationValues) => string) & {
  readonly locale?: TranslationLanguage
  readonly scope?: TranslationScope
}

// Required catalog gaps fail the coverage gate. This last resort prevents an
// unexpected provider error from exposing English or private technical details.
const UNAVAILABLE: Record<TranslationLanguage, string> = {
  en: 'This information is unavailable.',
  pt: 'Esta informação não está disponível.',
  es: 'Esta información no está disponible.',
}

export function hasTranslation(source: string, language: TranslationLanguage): boolean {
  return language === 'en' || Object.hasOwn(staticDict[language], source)
}

/** Pure: server and initial client rendering use precisely the same catalog. */
export function translateText(source: string, language: TranslationLanguage, values?: TranslationValues): string {
  const translated = language === 'en'
    ? source
    : Object.hasOwn(staticDict[language], source)
      ? staticDict[language][source]
      : /\p{L}/u.test(source) ? UNAVAILABLE[language] : source
  if (!values) return translated
  return translated.replace(/\{(\w+)\}/g, (match, key: string) => (
    Object.hasOwn(values, key) ? String(values[key]) : match
  ))
}

export function createTranslator(language: TranslationLanguage, scope: TranslationScope = 'app') {
  const t: UiTranslate = Object.assign(
    (source: string, values?: TranslationValues) => translateText(source, language, values),
    { locale: language, scope },
  )
  return {
    language,
    t,
    tn: (one: string, other: string, count: number, values?: TranslationValues) => {
      const locale = language === 'pt' ? 'pt-BR' : language === 'es' ? 'es-MX' : 'en-US'
      const source = new Intl.PluralRules(locale).select(count) === 'one' ? one : other
      return translateText(source, language, { ...values, count })
    },
  }
}
