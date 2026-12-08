import { parsePublicSlugParam } from '@/lib/estimate/public-url'
import {
  ESTIMATE_PREVIEW_ALT,
  ESTIMATE_PREVIEW_CONTENT_TYPE,
  ESTIMATE_PREVIEW_SIZE,
  buildEstimatePreviewCard,
  renderEstimatePreviewImage,
} from '@/lib/share/estimate-preview-image'
import { loadFriendlyEstimate, loadFriendlyEstimateLock } from '../public-data'

// Link-preview card for the friendly URL /estimate/<company>/<estimate slug>.
export const alt = ESTIMATE_PREVIEW_ALT
export const size = ESTIMATE_PREVIEW_SIZE
export const contentType = ESTIMATE_PREVIEW_CONTENT_TYPE

export default async function Image({
  params,
}: {
  params: Promise<{ token: string; estimateSlug: string }>
}) {
  const { estimateSlug } = await params
  const parsed = parsePublicSlugParam(estimateSlug)
  const card = await buildEstimatePreviewCard(
    parsed ? await loadFriendlyEstimateLock(parsed.shortToken) : { status: 'missing' },
    () => (parsed ? loadFriendlyEstimate(parsed.shortToken) : Promise.resolve(null)),
  )
  return renderEstimatePreviewImage(card)
}
