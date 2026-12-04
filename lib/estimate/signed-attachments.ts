import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isSectionVisible, resolvePresentationSettings } from '@/lib/estimate/presentation-settings'
import type { SignedEstimateAttachment } from '@/lib/estimate/signed-attachment-types'
import type { SignedContentSnapshot } from '@/lib/estimate/signed-snapshot'
import { getEstimatePhotos } from '@/lib/queries/estimate-photo'
import type { Photo } from '@/lib/queries/photo'
import type { StorageProvider } from '@/lib/storage'
import { renderPdfPhotoBytes, MAX_PHOTO_SOURCE_BYTES } from '@/lib/pdf/resolve-pdf-photos'

export const SIGNED_PHOTO_DIRECTORY = 'signed-estimate-photos'
const PHOTO_BUCKET = 'photos'
const MAX_ATTACHMENTS = 50
const ARCHIVE_TABLE = 'estimate_signature_photo_archives'
const DAY_MS = 24 * 60 * 60 * 1000

type EstimatePhotoContext = {
  id: string
  company_id: string
  project_id: string
  presentation_settings?: unknown
}

interface ReviewedAttachment {
  photo: Photo
  attachment: SignedEstimateAttachment
}

interface ReviewedPhoto extends ReviewedAttachment {
  bytes: Buffer
  contentType: string
}

function archivePath(companyId: string, estimateId: string, archive: string, photoId: string) {
  return `${companyId}/${SIGNED_PHOTO_DIRECTORY}/${estimateId}/${archive}/${photoId}`
}

function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

function contentType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  throw new Error('Unsupported estimate attachment image')
}

async function readBytes(storage: StorageProvider, path: string) {
  const blob = await storage.download(PHOTO_BUCKET, path)
  if (!blob.size || blob.size > MAX_PHOTO_SOURCE_BYTES) {
    throw new Error('Estimate attachment is empty or exceeds its size limit')
  }
  return Buffer.from(await blob.arrayBuffer())
}

export async function loadReviewPhotos(supabase: SupabaseClient, estimate: EstimatePhotoContext) {
  if (!isSectionVisible(resolvePresentationSettings(estimate.presentation_settings), 'photos')) return []
  return getEstimatePhotos(supabase, estimate.id, { companyId: estimate.company_id, projectId: estimate.project_id })
}

export async function readReviewedPhoto(storage: StorageProvider, photo: Photo): Promise<ReviewedPhoto> {
  const bytes = await readBytes(storage, photo.storage_path)
  return {
    photo,
    attachment: {
      id: photo.id,
      source_path: photo.storage_path,
      sort_order: photo.sort_order,
      caption: photo.caption,
      sha256: digest(bytes),
    },
    bytes,
    contentType: contentType(bytes),
  }
}

export async function readReviewedPhotos(storage: StorageProvider, photos: Photo[]) {
  if (photos.length > MAX_ATTACHMENTS) throw new Error('Too many estimate attachments for signing')
  const reviewed: ReviewedAttachment[] = []
  for (let index = 0; index < photos.length; index += 4) {
    const batch = photos.slice(index, index + 4)
    reviewed.push(...await Promise.all(batch.map(async (photo) => {
      const { attachment } = await readReviewedPhoto(storage, photo)
      return { photo, attachment }
    })))
  }
  return reviewed
}

export async function archiveReviewedPhotos(
  supabase: SupabaseClient,
  storage: StorageProvider,
  estimate: EstimatePhotoContext,
  reviewed: ReviewedAttachment[],
) {
  if (reviewed.length === 0) return undefined
  const archive = randomUUID()
  const { error } = await supabase.from(ARCHIVE_TABLE).insert({
    id: archive,
    estimate_id: estimate.id,
    company_id: estimate.company_id,
    photo_ids: reviewed.map(({ photo }) => photo.id),
  })
  if (error) throw new Error('Could not stage signed estimate attachments', { cause: error })

  for (const { photo, attachment } of reviewed) {
    const { bytes, contentType, attachment: current } = await readReviewedPhoto(storage, photo)
    if (current.sha256 !== attachment.sha256) throw new Error('Estimate attachment changed while preparing its archive')
    if (!await renderPdfPhotoBytes(bytes)) throw new Error('Estimate attachment cannot be exported to PDF')
    const path = archivePath(estimate.company_id, estimate.id, archive, photo.id)
    await storage.upload(PHOTO_BUCKET, path, bytes, { contentType, upsert: false })
  }
  return archive
}

/** Resolve only the archived bytes for v4. Older snapshots have no archive. */
export async function loadArchivedEstimatePhotos(
  storage: StorageProvider,
  estimate: EstimatePhotoContext,
  snapshot: SignedContentSnapshot,
): Promise<(Photo & { url: string })[]> {
  const photos: (Photo & { url: string })[] = []
  for (const attachment of snapshot.attachments ?? []) {
    const { path } = await readArchivedEstimatePhoto(storage, estimate, snapshot, attachment)
    photos.push({
      id: attachment.id,
      project_id: estimate.project_id,
      company_id: estimate.company_id,
      storage_path: path,
      sort_order: attachment.sort_order,
      caption: attachment.caption,
      signed_sha256: attachment.sha256,
      url: await storage.getSignedUrl(PHOTO_BUCKET, path, 3600),
      ai_description: null,
      created_at: '',
      position: null,
    })
  }
  return photos
}

export async function readArchivedEstimatePhoto(
  storage: StorageProvider,
  estimate: EstimatePhotoContext,
  snapshot: SignedContentSnapshot,
  attachment: SignedEstimateAttachment,
) {
  if (!snapshot.attachment_archive) throw new Error('Signed attachment archive is unavailable')
  const path = archivePath(estimate.company_id, estimate.id, snapshot.attachment_archive, attachment.id)
  const bytes = await readBytes(storage, path)
  if (digest(bytes) !== attachment.sha256) {
    throw new Error('Signed attachment no longer matches the recorded evidence')
  }
  return { path, bytes, contentType: contentType(bytes) }
}

interface UnpinnedArchive {
  id: string
  company_id: string
  estimate_id: string
  photo_ids: string[]
}

export async function sweepUnpinnedEstimatePhotoArchives(
  supabase: SupabaseClient,
  storage: StorageProvider,
  now = Date.now(),
) {
  const cutoff = new Date(now - DAY_MS).toISOString()
  const { data, error } = await supabase.from(ARCHIVE_TABLE)
    .select('id, company_id, estimate_id, photo_ids')
    .is('signature_id', null).lt('created_at', cutoff)
    .order('created_at').order('id').limit(100)
  if (error) throw new Error('Could not list unpinned signature archives', { cause: error })

  let removed = 0
  for (const archive of (data ?? []) as UnpinnedArchive[]) {
    try {
      for (const photoId of archive.photo_ids) {
        await storage.delete(PHOTO_BUCKET, archivePath(archive.company_id, archive.estimate_id, archive.id, photoId))
      }
      const { error: deleteError } = await supabase.from(ARCHIVE_TABLE)
        .delete().eq('id', archive.id).is('signature_id', null).lt('created_at', cutoff)
      if (!deleteError) removed++
    } catch {
      // Keep the staging row for another sweep if object storage is unavailable.
    }
  }
  return removed
}
