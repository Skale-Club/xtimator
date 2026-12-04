import { redirect } from 'next/navigation'
import { isEstimateLinkId, projectEstimateHref } from '@/lib/projects/estimate-href'

/** Compatibility for notifications and emails already sent with the nested URL. */
export default async function LegacyEstimatePage({
  params,
}: {
  params: Promise<{ id: string; estimateId: string }>
}) {
  const { id, estimateId } = await params
  if (!isEstimateLinkId(id) || !isEstimateLinkId(estimateId)) redirect('/notifications')
  redirect(projectEstimateHref(id, estimateId))
}
