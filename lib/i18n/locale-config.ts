export type Language = 'en' | 'pt' | 'es'

export const DEFAULT_UI_LANGUAGE: Language = 'en'
export const UI_LOCALES: Record<Language, string> = { en: 'en-US', pt: 'pt-BR', es: 'es-MX' }
export const UI_LANGUAGE_COOKIE = 'academy_ui_lang'
export const UI_LANGUAGE_STORAGE_KEY = 'language'
export const UI_LANGUAGE_COOKIE_ATTRIBUTES = 'Path=/; Max-Age=31536000; SameSite=Lax'
export const UI_LANGUAGE_BOOTSTRAP_ATTRIBUTE = 'data-ui-language-bootstrap'

// These English-only routes use force-static to preserve their shared HTML cache.
export const ENGLISH_STATIC_ROUTE_PATTERN = /^\/(?:blog(?:\/|$)|industries(?:\/|$)|privacy-policy\/?$|terms-of-service\/?$)/

export function parseUiLanguage(value: unknown): Language | null {
  return value === 'en' || value === 'pt' || value === 'es' ? value : null
}
