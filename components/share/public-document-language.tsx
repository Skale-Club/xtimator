import { ScopedLanguageProvider, type Language } from '@/lib/i18n/language-context'

export function PublicDocumentLanguage({
  language,
  children,
}: {
  language: Language | null
  children: React.ReactNode
}) {
  if (!language) return children

  return (
    <ScopedLanguageProvider language={language}>
      <div lang={language === 'pt' ? 'pt-BR' : language}>{children}</div>
    </ScopedLanguageProvider>
  )
}
