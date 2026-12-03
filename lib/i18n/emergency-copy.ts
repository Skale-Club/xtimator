// Kept independent of the main catalog/provider so the root error UI still
// works when application modules fail to load.
export const emergencyCopy = {
  en: { title: 'Something went wrong.', detail: 'Please try again.', retry: 'Try again', errorId: 'Error ID' },
  pt: { title: 'Algo deu errado.', detail: 'Tente novamente.', retry: 'Tentar novamente', errorId: 'ID do erro' },
  es: { title: 'Algo salió mal.', detail: 'Inténtalo de nuevo.', retry: 'Intentar de nuevo', errorId: 'ID del error' },
} as const

export type EmergencyLanguage = keyof typeof emergencyCopy

export function emergencyLanguage(cookie: string, stored: unknown): EmergencyLanguage {
  const value = cookie.match(/(?:^|;\s*)academy_ui_lang=([^;]*)/)?.[1]
  const valid = (candidate: unknown): candidate is EmergencyLanguage => candidate === 'en' || candidate === 'pt' || candidate === 'es'
  return valid(value) ? value : valid(stored) ? stored : 'en'
}
