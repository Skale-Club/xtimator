import { PublicDocumentLanguage } from '@/components/share/public-document-language'
import { loadCanonicalEstimateLock } from '../public-data'

export default async function CanonicalEstimateLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  // If the lock read itself fails, leave its error to the page boundary.
  const lock = await loadCanonicalEstimateLock(token).catch(() => null)
  const language = lock && lock.status !== 'missing' ? lock.language : null

  return <PublicDocumentLanguage language={language}>{children}</PublicDocumentLanguage>
}
