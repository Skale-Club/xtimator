import 'server-only'

import { cookies } from 'next/headers'
import { DEFAULT_UI_LANGUAGE, parseUiLanguage, UI_LANGUAGE_COOKIE } from './locale-config'
import { createTranslator } from './translator'

/** A missing preference allows a one-time migration of the legacy browser value. */
export async function readRequestUiLanguage() {
  return parseUiLanguage((await cookies()).get(UI_LANGUAGE_COOKIE)?.value)
}

export async function getRequestTranslator() {
  return createTranslator(await readRequestUiLanguage() ?? DEFAULT_UI_LANGUAGE)
}
