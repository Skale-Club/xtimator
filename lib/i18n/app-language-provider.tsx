'use client'

import { usePathname, useRouter } from 'next/navigation'
import { ENGLISH_STATIC_ROUTE_PATTERN, type Language } from './locale-config'
import { LanguageProvider } from './language-context'

export function AppLanguageProvider({
  initialLanguage,
  children,
}: {
  initialLanguage: Language | null
  children: React.ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  return (
    <LanguageProvider
      initialLanguage={initialLanguage}
      staticEnglish={pathname !== null && ENGLISH_STATIC_ROUTE_PATTERN.test(pathname)}
      onPreferencePersisted={router.refresh}
    >
      {children}
    </LanguageProvider>
  )
}
