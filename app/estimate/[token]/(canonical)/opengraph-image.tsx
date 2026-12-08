import {
  ESTIMATE_PREVIEW_ALT,
  ESTIMATE_PREVIEW_CONTENT_TYPE,
  ESTIMATE_PREVIEW_SIZE,
  buildEstimatePreviewCard,
  renderEstimatePreviewImage,
} from '@/lib/share/estimate-preview-image'
import { loadCanonicalEstimate, loadCanonicalEstimateLock } from '../public-data'

// Link-preview card for /estimate/<share token>: the estimate's own name and
// the sending company's branding instead of the platform's generic image.
export const alt = ESTIMATE_PREVIEW_ALT
export const size = ESTIMATE_PREVIEW_SIZE
export const contentType = ESTIMATE_PREVIEW_CONTENT_TYPE

export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const card = await buildEstimatePreviewCard(
    await loadCanonicalEstimateLock(token),
    () => loadCanonicalEstimate(token),
  )
  return renderEstimatePreviewImage(card)
}
