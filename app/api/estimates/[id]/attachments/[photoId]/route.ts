import { loadReviewPhotos, readArchivedEstimatePhoto, readReviewedPhoto } from '@/lib/estimate/signed-attachments'
import { checkShareAccess, readClientIp } from '@/lib/estimates/public-access'
import { rateLimit } from '@/lib/ratelimit'
import { serverStorage } from '@/lib/storage/server'
import { requireServiceClient } from '@/lib/supabase/service'
import { loadLatestSignedSnapshot } from '@/lib/queries/estimate-signature'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }
const notFound = () => new Response(null, { status: 404, headers })

function imageResponse({ bytes, contentType }: { bytes: Buffer; contentType: string }) {
  return new Response(new Uint8Array(bytes), {
    headers: { ...headers, 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' },
  })
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; photoId: string }> },
) {
  const { id, photoId } = await params
  const query = new URL(request.url).searchParams
  const token = query.get('token') ?? ''
  const sha256 = query.get('sha256') ?? ''
  if (![id, photoId, token].every((value) => UUID.test(value)) || !/^[0-9a-f]{64}$/.test(sha256)) {
    return notFound()
  }
  try {
    const limit = await rateLimit('ipPerMinute', `estimate-review-photos:${(await readClientIp()) ?? 'no-ip'}`)
    if (!limit.allowed) return new Response(null, { status: 429, headers })
    const supabase = requireServiceClient()
    const { data: estimate, error } = await supabase.from('estimates').select(
      'id, company_id, project_id, presentation_settings, generation_staged, share_token, share_expires_at, share_password_hash, client_response, is_current',
    ).eq('id', id).eq('share_token', token).maybeSingle()
    if (error || !estimate || estimate.generation_staged || (await checkShareAccess(estimate, token)) !== 'ok') {
      return notFound()
    }
    const storage = serverStorage(supabase)
    if (estimate.client_response === 'accepted') {
      const signature = await loadLatestSignedSnapshot(supabase, id)
      const snapshot = signature?.signed_content
      const attachment = snapshot?.attachments?.find((candidate) => candidate.id === photoId && candidate.sha256 === sha256)
      return snapshot?.version === 4 && attachment
        ? imageResponse(await readArchivedEstimatePhoto(storage, estimate, snapshot, attachment))
        : notFound()
    }
    if (estimate.client_response || estimate.is_current === false) return notFound()
    const photos = await loadReviewPhotos(supabase, estimate)
    const photo = photos.find((candidate) => candidate.id === photoId)
    if (!photo) return notFound()
    const reviewed = await readReviewedPhoto(storage, photo)
    if (reviewed.attachment.sha256 !== sha256) return new Response(null, { status: 409, headers })
    return imageResponse(reviewed)
  } catch {
    return new Response(null, { status: 503, headers })
  }
}
