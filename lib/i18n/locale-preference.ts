import {
  parseUiLanguage,
  UI_LANGUAGE_COOKIE,
  UI_LANGUAGE_COOKIE_ATTRIBUTES,
  UI_LANGUAGE_STORAGE_KEY,
  type Language,
} from './locale-config'

export function readUiLanguageCookie() {
  try {
    const cookie = document.cookie.split(';').find(part => part.trimStart().startsWith(`${UI_LANGUAGE_COOKIE}=`))
    return parseUiLanguage(cookie?.trimStart().slice(UI_LANGUAGE_COOKIE.length + 1))
  } catch {
    return null
  }
}

export function readStoredUiLanguage() {
  try {
    return parseUiLanguage(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY))
  } catch {
    return null
  }
}

export function persistUiLanguageCookie(language: Language) {
  try {
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${UI_LANGUAGE_COOKIE}=${language}; ${UI_LANGUAGE_COOKIE_ATTRIBUTES}${secure}`
    return readUiLanguageCookie() === language
  } catch {
    return false
  }
}

export function persistStoredUiLanguage(language: Language) {
  try {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, language)
  } catch {
    // The cookie and in-memory preference remain available on their own.
  }
}
