// @vitest-environment node
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { StorageProvider } from '@/lib/storage'
import type { Photo } from '@/lib/queries/photo'
import type { SignedContentSnapshot } from '@/lib/estimate/signed-snapshot'
import {
  archiveReviewedPhotos,
  loadArchivedEstimatePhotos,
  readReviewedPhotos,
  sweepUnpinnedEstimatePhotoArchives,
} from '@/lib/estimate/signed-attachments'
import { resolvePdfPhotos } from '@/lib/pdf/resolve-pdf-photos'

it('opens the frozen image and caption after the source disappears, and refuses incomplete signed PDFs', async () => {
  const estimate = { id: 'estimate', company_id: 'company', project_id: 'project' }
  const original = await sharp({
    create: { width: 64, height: 48, channels: 3, background: '#283c54' },
  }).webp().toBuffer()
  const photo = {
    id: 'door', storage_path: 'company/project/door.webp', caption: 'Original front door', sort_order: 2,
  } as Photo
  const objects = new Map<string, Buffer>([[photo.storage_path, original]])
  const storage: StorageProvider = {
    download: async (_bucket: string, path: string) => {
      const bytes = objects.get(path)
      if (!bytes) throw new Error('missing fixture object')
      return new Blob([new Uint8Array(bytes)])
    },
    upload: async (_bucket, path, bytes) => {
      if (!Buffer.isBuffer(bytes)) throw new Error('expected a fixture buffer')
      objects.set(path, bytes)
      return { path }
    },
    getSignedUrl: async (_bucket: string, path: string) => `https://files.example.invalid/${path}`,
    getPublicUrl: () => { throw new Error('expected a private fixture object') },
    delete: async (_bucket, path) => { objects.delete(path) },
    list: async () => [],
  }
  const insert = vi.fn().mockResolvedValue({ error: null })
  const supabase = { from: vi.fn(() => ({ insert })) } as unknown as SupabaseClient
  const reviewed = await readReviewedPhotos(storage, [photo])
  const archive = await archiveReviewedPhotos(supabase, storage, estimate, reviewed)
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({ estimate_id: estimate.id, photo_ids: ['door'] }))
  const snapshot = {
    version: 4, attachment_archive: archive, attachments: reviewed.map(({ attachment }) => attachment),
  } as SignedContentSnapshot

  objects.delete(photo.storage_path)
  photo.caption = 'Changed live scope'
  const frozen = await loadArchivedEstimatePhotos(storage, estimate, snapshot)
  expect(frozen).toMatchObject([{
    caption: 'Original front door', sort_order: 2,
    signed_sha256: createHash('sha256').update(original).digest('hex'),
  }])
  expect(await resolvePdfPhotos(frozen, storage)).toMatchObject([{ caption: 'Original front door' }])

  objects.set(frozen[0].storage_path, Buffer.from('corrupt bytes'))
  await expect(loadArchivedEstimatePhotos(storage, estimate, snapshot)).rejects.toThrow('recorded evidence')
  await expect(resolvePdfPhotos(frozen, storage)).rejects.toThrow('verified signed attachment')
  objects.delete(frozen[0].storage_path)
  await expect(resolvePdfPhotos(frozen, storage)).rejects.toThrow('verified signed attachment')
})

it('keeps an orphan staging row available for retry if object deletion fails', async () => {
  const archive = { id: 'archive', company_id: 'company', estimate_id: 'estimate', photo_ids: ['photo'] }
  const query = {
    select: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    lt: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: [archive], error: null }),
    delete: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
  }
  const supabase = { from: vi.fn(() => query) } as unknown as SupabaseClient
  const removeObject = vi.fn().mockRejectedValue(new Error('storage unavailable'))
  const storage = { delete: removeObject } as unknown as StorageProvider
  const now = Date.parse('2026-12-04T15:00:00Z')

  expect(await sweepUnpinnedEstimatePhotoArchives(supabase, storage, now)).toBe(0)
  expect(query.is).toHaveBeenCalledWith('signature_id', null)
  expect(query.lt).toHaveBeenCalledWith('created_at', '2026-12-03T15:00:00.000Z')
  expect(removeObject).toHaveBeenCalledWith('photos', 'company/signed-estimate-photos/estimate/archive/photo')
  expect(query.delete).not.toHaveBeenCalled()
})
