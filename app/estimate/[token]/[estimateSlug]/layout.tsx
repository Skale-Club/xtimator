import { PublicDocumentLanguage } from '@/components/share/public-document-language'
import { parsePublicSlugParam } from '@/lib/estimate/public-url'
import { loadFriendlyEstimateLock } from '../public-data'

export default async function FriendlyEstimateLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ estimateSlug: string }>
}) {
  const { estimateSlug } = await params
  const parsed = parsePublicSlugParam(estimateSlug)
  const lock = parsed ? await loadFriendlyEstimateLock(parsed.shortToken).catch(() => null) : null
  const language = lock && lock.status !== 'missing' ? lock.language : null

  return <PublicDocumentLanguage language={language}>{children}</PublicDocumentLanguage>
}
