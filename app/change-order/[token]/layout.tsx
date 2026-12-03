import type { Metadata } from 'next'
import { PublicDocumentLanguage } from '@/components/share/public-document-language'
import { isSupportedLanguage } from '@/lib/i18n/resolve-estimate-language'
import { PRIVATE_ROBOTS } from '@/lib/seo/route-policy'
import { loadPublicChangeOrder } from './public-data'

export const metadata: Metadata = { robots: PRIVATE_ROBOTS }

// Same forced-light stage as the public estimate page (app/estimate/[token]/layout.tsx).
export default async function ChangeOrderShareLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const data = await loadPublicChangeOrder(token).catch(() => null)
  const documentLanguage = data?.estimate.language

  return (
    <div data-theme="light" className="min-h-screen bg-[hsl(var(--doc-stage))] text-foreground">
      <PublicDocumentLanguage language={isSupportedLanguage(documentLanguage) ? documentLanguage : null}>
        {children}
      </PublicDocumentLanguage>
    </div>
  )
}
