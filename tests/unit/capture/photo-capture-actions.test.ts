import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  from: vi.fn(),
  auth: { getClaims: vi.fn(async () => ({ data: { claims: { sub: 'user-1' } } })) },
  upload: vi.fn(async (_bucket: string, _path: string) => undefined),
  remove: vi.fn(async () => undefined),
  encode: vi.fn(async () => Buffer.from('test WebP')),
  reserve: vi.fn<() => Promise<{ data: string }>>(),
  photoInsertError: vi.fn<() => { code: string; message: string } | null>(),
  writeFence: vi.fn(async (): Promise<{ error: { message: string } | null }> => ({ error: null })),
  insertActivity: vi.fn(async () => ({ error: null })),
}))

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: fake.auth, from: fake.from }) }))
vi.mock('@/lib/storage/server', () => ({ serverStorage: () => ({ upload: fake.upload, delete: fake.remove }) }))
vi.mock('@/lib/image/webp', () => ({ normalizeJobPhoto: fake.encode, JOB_PHOTO_MAX_INPUT_BYTES: 18_000_000 }))
vi.mock('@/lib/billing/plan-features', () => ({
  getJobPhotoPolicy: async () => ({ allowed: true, tier: 'pro', maxEdge: 2000, maxBytes: 500000, storageBytes: 10_000_000 }),
}))
vi.mock('@/lib/supabase/service', () => ({ requireServiceClient: () => ({ from: fake.from, rpc: fake.reserve }) }))
vi.mock('@/lib/queries/active-company', () => ({ getActiveCompanyId: async () => 'company-1' }))
vi.mock('@/lib/demo/guard', () => ({ assertWritable: async () => null }))
vi.mock('@/lib/billing/access-guard', () => ({ billingEditDenied: async () => null }))
vi.mock('@/lib/entitlements-server', () => ({ getEntitlementsForTier: async () => ({ maxPhotosPerEstimate: 16 }) }))
vi.mock('@/lib/projects/cover', () => ({
  findProjectCoveredByPhoto: async () => null,
  releaseCoverOfDeletedPhoto: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { removeCapturePhoto, uploadProjectPhoto } from '@/lib/actions/photo'

const project = 'project-1'
const uploadId = '00000000-0000-4000-8000-000000000001'
const rows = new Map<string, Record<string, string>>()

function photoQuery() {
  const filters = new Map<string, string>()
  let candidate: Record<string, string> | undefined
  let removing = false
  function find() {
    return [...rows.values()].find((row) => [...filters].every(([key, value]) => row[key] === value)) ?? null
  }
  const result = {
    select: () => result,
    eq: (key: string, value: string) => { filters.set(key, value); return result },
    upsert: (row: Record<string, string>) => { candidate = row; return result },
    delete: () => { removing = true; return result },
    single: async () => ({ data: find(), error: null }),
    maybeSingle: async () => {
      if (!candidate) return { data: find(), error: null }
      const error = fake.photoInsertError()
      if (error) return { data: null, error }
      if (rows.has(candidate.id)) return { data: null, error: null }
      rows.set(candidate.id, candidate)
      return { data: candidate, error: null }
    },
    then(resolve: (value: unknown) => void) {
      const existing = find()
      if (removing && existing) rows.delete(existing.id)
      resolve({ count: rows.size, error: null })
    },
  }
  return result
}

function form() {
  const data = new FormData()
  data.set('file', new File(['test photo'], 'walkthrough.jpg', { type: 'image/jpeg' }))
  return data
}

beforeEach(() => {
  vi.clearAllMocks()
  rows.clear()
  fake.photoInsertError.mockReturnValue(null)
  fake.reserve.mockResolvedValue({ data: 'reserved' })
  fake.from.mockImplementation((table: string) => {
    if (table === 'job_photo_upload_reservations') {
      return { delete: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) }
    }
    if (table === 'photos') return photoQuery()
    if (table === 'capture_photo_cancellations') return { upsert: fake.writeFence }
    if (table === 'estimate_activity') return { insert: fake.insertActivity }
    if (table === 'estimate_photos') return { select: () => ({ eq: async () => ({ data: [] }) }) }
    if (table === 'companies') return { select: () => ({ eq: () => ({ single: async () => ({ data: { tier: 'free' } }) }) }) }
    if (table === 'projects') return {
      select: () => ({
        eq: (_column: string, id: string) => ({
          eq: () => ({ maybeSingle: async () => ({ data: id === project ? { id } : null }) }),
          single: async () => ({ data: { status: 'active' } }),
        }),
      }),
    }
    throw new Error(`Unexpected table ${table}`)
  })
})

describe('Capture photo identity and cleanup', () => {
  it('blocks the object write when the company allowance is exhausted', async () => {
    fake.reserve.mockResolvedValueOnce({ data: 'storage_limit' })
    expect(await uploadProjectPhoto(project, form(), 0, uploadId)).toMatchObject({ code: 'photo_storage_limit' })
    expect(fake.upload).not.toHaveBeenCalled()
  })

  it('reuses a saved capture photo after a lost response', async () => {
    const first = await uploadProjectPhoto(project, form(), 0, uploadId)
    expect(first).toMatchObject({ data: { project_id: project, company_id: 'company-1' } })
    expect(await uploadProjectPhoto(project, form(), 0, uploadId)).toEqual(first)
    expect(rows.size).toBe(1)
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(fake.encode).toHaveBeenCalledTimes(1)
    expect(fake.insertActivity).toHaveBeenCalledTimes(1)
  })

  it('writes the cancellation before deleting the verified storage object', async () => {
    const uploaded = await uploadProjectPhoto(project, form(), 0, uploadId)
    if (!('data' in uploaded) || !uploaded.data) throw new Error('Expected upload success')
    expect(await removeCapturePhoto(project, uploadId)).toEqual({ data: true })
    expect(fake.writeFence).toHaveBeenCalledWith({
      company_id: 'company-1', project_id: project, photo_id: uploaded.data.id,
    }, { onConflict: 'project_id,company_id,photo_id', ignoreDuplicates: true })
    expect(fake.writeFence.mock.invocationCallOrder[0]).toBeLessThan(fake.remove.mock.invocationCallOrder[0])
    expect(fake.remove).toHaveBeenCalledWith('photos', uploaded.data.storage_path)
    expect(rows.size).toBe(0)
    expect(await removeCapturePhoto(project, uploadId)).toEqual({ data: true })
    expect(fake.remove).toHaveBeenCalledTimes(1)
  })

  it('makes no storage calls for a foreign project or an upload without a matching row', async () => {
    expect(await uploadProjectPhoto('different-project', form(), 0, uploadId)).toEqual({ error: 'Project not found.' })
    expect(await removeCapturePhoto(project, uploadId)).toEqual({ data: true })
    expect(fake.upload).not.toHaveBeenCalled()
    expect(fake.remove).not.toHaveBeenCalled()
  })

  it('deletes its unreferenced object when a committed cancellation rejects the late insert', async () => {
    fake.photoInsertError.mockReturnValueOnce({ code: '23514', message: 'Capture photo upload was canceled' })
    expect(await uploadProjectPhoto(project, form(), 0, uploadId)).toMatchObject({ code: 'capture_canceled' })
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(fake.remove).toHaveBeenCalledWith('photos', fake.upload.mock.calls[0][1])
    expect(rows.size).toBe(0)
  })

  it('does not delete the object referenced by the upload that won the insert race', async () => {
    fake.upload.mockImplementationOnce(async (_bucket, path) => {
      const id = path.split('/').at(-1)!.slice(0, 36)
      rows.set(id, { id, company_id: 'company-1', project_id: project, storage_path: path })
    })
    fake.photoInsertError.mockReturnValueOnce({ code: '23514', message: 'Capture photo upload was canceled' })
    expect(await uploadProjectPhoto(project, form(), 0, uploadId)).toMatchObject({ code: 'capture_canceled' })
    expect(rows.size).toBe(1)
    expect(fake.remove).not.toHaveBeenCalled()
  })

  it('returns a retryable removal error if the cancellation write fails', async () => {
    fake.writeFence.mockRejectedValueOnce(new Error('Network error'))
    expect(await removeCapturePhoto(project, uploadId)).toEqual({ error: 'Failed to save photo removal. Please try again.' })

    fake.writeFence.mockResolvedValueOnce({ error: { message: 'Unavailable' } })
    expect(await removeCapturePhoto(project, uploadId)).toEqual({ error: 'Failed to save photo removal. Please try again.' })
    expect(fake.remove).not.toHaveBeenCalled()
  })
})
