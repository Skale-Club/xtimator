import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LanguageProvider, type Language } from '@/lib/i18n/language-context'

// React's escape sequences for HTML text, decoded after removing markup.
const htmlText: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'",
}

export function noticeText(message: unknown, language: Language): string {
  return renderToStaticMarkup(
    <LanguageProvider initialLanguage={language}>{message as ReactNode}</LanguageProvider>,
  ).replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|#x27);/g, entity => htmlText[entity])
}
