import { staticDict } from './translations'
import { translateText, type TranslationLanguage } from './translator'

// Schema factories in older screens may already have resolved their message.
// Recover only exact, checked-in messages (never arbitrary provider/user text)
// so an error still on screen also follows a later language change.
const sourceMessages = new Map<string, string>()
for (const dictionary of [staticDict.pt, staticDict.es]) {
  for (const [source, translated] of Object.entries(dictionary)) {
    if (!sourceMessages.has(translated)) sourceMessages.set(translated, source)
  }
}

function canonicalMessage(message: string) {
  if (Object.hasOwn(staticDict.pt, message) || Object.hasOwn(staticDict.es, message)) return message
  return sourceMessages.get(message) ?? message
}

/** Zod defaults and server field errors have no runtime translation dependency. */
export function validationMessage(message: string, type: string | undefined, language: TranslationLanguage): string {
  message = canonicalMessage(message)
  if (language === 'en') return message
  if (Object.hasOwn(staticDict[language], message)) return translateText(message, language)

  const source = /email/i.test(message) && /^(invalid_format|invalid_string|pattern)$/.test(type ?? '')
    ? 'Enter a valid email address.'
    : /url/i.test(message) && /^(invalid_format|invalid_string|pattern)$/.test(type ?? '')
      ? 'Enter a valid URL.'
      : type === 'too_small' || type === 'minLength' || type === 'min'
        ? 'This value is too short or too small.'
        : type === 'too_big' || type === 'maxLength' || type === 'max'
          ? 'This value is too long or too large.'
          : type === 'required' ? 'This field is required.'
            : type === 'invalid_value' || type === 'invalid_type' ? 'Choose a valid value.'
              : 'Check this field.'
  return translateText(source, language)
}

/** For hand-built error panels that do not use react-hook-form's FormMessage. */
export function uiErrorMessage(message: string, language: TranslationLanguage): string {
  message = canonicalMessage(message)
  if (language === 'en') return message
  if (Object.hasOwn(staticDict[language], message)) return translateText(message, language)
  return translateText('Something went wrong. Please try again.', language)
}
