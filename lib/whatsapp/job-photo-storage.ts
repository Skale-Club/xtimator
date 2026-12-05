import 'server-only'
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { getJobPhotoPolicy } from '@/lib/billing/plan-features'
import { getEntitlementsForTier } from '@/lib/entitlements-server'
import { normalizeJobPhoto } from '@/lib/image/webp'
import { serverStorage } from '@/lib/storage/server'

const MAX_PHOTOS_PER_PROJECT = 50

type PhotoScope = { id: string; companyId: string; projectId: string }

export async function findSavedWhatsAppPhoto(svc: SupabaseClient, scope: PhotoScope) {
  const { data, error } = await svc.from('photos').select('storage_path, ai_description')
    .eq('id', scope.id).eq('company_id', scope.companyId).eq('project_id', scope.projectId).maybeSingle()
  if (error) throw new Error('Could not read the saved WhatsApp photo', { cause: error })
  if (data && !data.storage_path.startsWith(`${scope.companyId}/whatsapp/`)) {
    throw new Error('Saved WhatsApp photo has an unexpected storage path')
  }
  return data
}

export async function reserveWhatsAppPhoto(
  svc: SupabaseClient,
  scope: PhotoScope,
  image: Buffer,
  policy: Awaited<ReturnType<typeof getJobPhotoPolicy>>,
) {
  const optimized = await normalizeJobPhoto(image, policy.maxEdge, policy.maxBytes)
  const digest = createHash('sha256').update(optimized).digest('hex')
  const storagePath = `${scope.companyId}/whatsapp/${scope.id}-${digest}.webp`
  const trial = policy.tier === 'trial'
  const entitlements = await getEntitlementsForTier(trial ? 'free' : policy.tier)
  const tierCap = entitlements.maxPhotosPerEstimate
  const projectLimit = Math.min(MAX_PHOTOS_PER_PROJECT,
    Number.isFinite(tierCap) && tierCap >= 0 ? tierCap : MAX_PHOTOS_PER_PROJECT,
    trial ? policy.maxTrialPhotos : MAX_PHOTOS_PER_PROJECT)
  const { data, error } = await svc.rpc('reserve_job_photo_upload', {
    p_photo_id: scope.id,
    p_company_id: scope.companyId,
    p_project_id: scope.projectId,
    p_storage_path: storagePath,
    p_storage_bytes: optimized.length,
    p_company_limit: policy.storageBytes,
    p_project_limit: projectLimit,
    p_trial_capture: trial,
  })
  if (error) throw new Error('Could not reserve the WhatsApp photo', { cause: error })
  if (data === 'storage_limit' || data === 'project_limit') return { reason: 'photo_storage_limit' } as const
  if (data !== 'reserved' && data !== 'existing') return { reason: 'photo_storage_failed' } as const

  // An identical pending reservation can resume the upload. The key includes
  // the normalized bytes, so concurrent retries only overwrite identical data.
  await serverStorage(svc).upload('photos', storagePath, optimized, { contentType: 'image/webp', upsert: true })
  return { storagePath, trial, bytes: optimized.length }
}
