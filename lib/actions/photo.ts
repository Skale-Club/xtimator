'use server'

import { createHash } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'
import { serverStorage } from '@/lib/storage/server'
import { JOB_PHOTO_MAX_INPUT_BYTES, normalizeJobPhoto } from '@/lib/image/webp'
import { revalidatePath } from 'next/cache'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { assertWritable } from '@/lib/demo/guard'
import { billingCreateDenied, billingEditDenied } from '@/lib/billing/access-guard'
import { getJobPhotoPolicy, hasPlanCapability } from '@/lib/billing/plan-features'
import { requireServiceClient } from '@/lib/supabase/service'
import { isEstimateLocked } from '@/lib/estimate/lock'
import { getEntitlementsForTier } from '@/lib/entitlements-server'
import { findProjectCoveredByPhoto, releaseCoverOfDeletedPhoto } from '@/lib/projects/cover'
import { deterministicUuid } from '@/lib/ids/deterministic-uuid'
import type { Photo } from '@/lib/queries/photo'

// Security-hardening S3 (audit finding B / fix-pack F2, finding #9) — SAME
// error message addPhotoToEstimate/removePhotoFromEstimate's guard
// (lib/actions/estimate-photo.ts's assertPhotoMutationAllowed) returns, so a
// caller sees identical wording regardless of which mutation path it hit.
const ESTIMATE_LOCKED_ERROR =
  'This estimate was answered by the client and is locked. If it was declined, revise and reopen it; if it was accepted, add a change order.'

async function getAuthContext(requireLegacyAccess = true) {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' as const }

  const activeCompanyId = await getActiveCompanyId()
  if (!activeCompanyId) return { error: 'No company found' as const }

  // getActiveCompanyId() already validated membership (company_members FK →
  // companies), so the company row provably exists — skip a redundant SELECT.
  const company = { id: activeCompanyId }

  const denied = await assertWritable()
  if (denied) return denied
  // SEED-055 Phase D: a paywalled company is read-only.
  if (requireLegacyAccess) {
    const billingDenied = await billingEditDenied(activeCompanyId)
    if (billingDenied) return billingDenied
  }

  return { supabase, company }
}

// Pre-launch audit fix (A-3): the client caps photo capture at 16
// (capture-recorder.tsx), but that's UI-only — nothing server-side stopped a
// caller from creating hundreds of photo rows for one project, each of which
// the analyze-photos job would otherwise try to run through paid Vision
// analysis (that job now also caps itself at MAX_PHOTOS_PER_JOB=20 — see
// lib/inngest/functions/analyze-photos.ts — but capping creation too avoids
// unbounded row/storage growth from the same abuse path).
//
// This is the OUTER bound; the tier's maxPhotosPerEstimate (lib/entitlements.ts,
// editable in billing_config) is enforced below it and can only lower the cap.
const MAX_PHOTOS_PER_PROJECT = 50
const CAPTURE_UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CANCELED_CAPTURE = 'Capture photo upload was canceled'
const PHOTO_PLAN_REQUIRED = 'New job photos require an eligible plan.'
type PhotoClient = Awaited<ReturnType<typeof createClient>>

function capturePhotoId(companyId: string, projectId: string, uploadId: string): string {
  return deterministicUuid(`capture-photo:${JSON.stringify([companyId, projectId, uploadId.toLowerCase()])}`)
}

function captureStoragePrefix(companyId: string, projectId: string, id: string) {
  return `${companyId}/${projectId}/${id}-`
}

function isCaptureStoragePath(path: string, companyId: string, projectId: string, id: string) {
  const prefix = captureStoragePrefix(companyId, projectId, id)
  return path.startsWith(prefix) && /^[a-f0-9]{64}\.webp$/.test(path.slice(prefix.length))
}

async function findCapturePhoto(supabase: PhotoClient, companyId: string, projectId: string, id: string) {
  return supabase.from('photos').select('*').eq('company_id', companyId).eq('project_id', projectId).eq('id', id).maybeSingle()
}

async function getTierPhotoCap(
  supabase: Awaited<ReturnType<typeof createClient>>,
  companyId: string,
): Promise<{ tier: string; max: number } | null> {
  try {
    const { data } = await supabase.from('companies').select('tier').eq('id', companyId).single()
    const tier = (data as { tier?: string } | null)?.tier ?? 'free'
    const entitlements = await getEntitlementsForTier(tier)
    const max = entitlements.maxPhotosPerEstimate
    if (!Number.isFinite(max) || max < 0) return null
    return { tier, max }
  } catch {
    return null
  }
}

export async function createPhoto(
  projectId: string,
  storagePath: string,
  sortOrder: number
) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  if (!await hasPlanCapability(company.id, 'jobPhotos').catch(() => false)) {
    return { error: PHOTO_PLAN_REQUIRED }
  }
  return savePhoto(supabase, company.id, projectId, storagePath, sortOrder)
}

async function savePhoto(
  supabase: PhotoClient,
  companyId: string,
  projectId: string,
  storagePath: string,
  sortOrder: number,
  captureId?: string,
  allocation?: { id: string; bytes: number; trial: boolean },
): Promise<
  | { data: Photo; error?: never; code?: never }
  | { data?: never; error: string; code?: 'capture_canceled' }
> {
  if (!storagePath.startsWith(`${companyId}/`)) {
    return { error: 'Invalid photo path.' }
  }

  const { count: existingCount } = await supabase
    .from('photos')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
  if ((existingCount ?? 0) >= MAX_PHOTOS_PER_PROJECT) {
    return { error: `This project already has the maximum of ${MAX_PHOTOS_PER_PROJECT} photos.` }
  }

  // Tier entitlement: maxPhotosPerEstimate (free/pro 20, business 50 by default).
  // Best-effort lookup: if the tier cannot be read, only the hardcoded outer
  // bound above applies (never block a photo because of a lookup failure).
  const tierCap = await getTierPhotoCap(supabase, companyId)
  if (tierCap !== null && (existingCount ?? 0) >= tierCap.max) {
    return {
      error: `Your ${tierCap.tier} plan allows up to ${tierCap.max} photos per estimate. Remove a photo or upgrade to add more.`,
    }
  }

  const row = {
    project_id: projectId, company_id: companyId, storage_path: storagePath, sort_order: sortOrder,
    ...(allocation ? { id: allocation.id, storage_bytes: allocation.bytes, trial_capture: allocation.trial } : {}),
  }
  const photos = supabase.from('photos')
  const { data: photo, error: insertError } = captureId
    ? await photos.upsert({ ...row, id: captureId }, { onConflict: 'id', ignoreDuplicates: true }).select().maybeSingle()
    : await photos.insert(row).select().single()

  if (captureId && !insertError && !photo) {
    const { data } = await findCapturePhoto(supabase, companyId, projectId, captureId)
    if (data && isCaptureStoragePath(data.storage_path, companyId, projectId, captureId)) return { data: data as Photo }
  }

  if (captureId && insertError?.code === '23514' && insertError.message === CANCELED_CAPTURE) {
    return { error: CANCELED_CAPTURE, code: 'capture_canceled' }
  }
  if (insertError || !photo) {
    return { error: 'Failed to create photo. Please try again.' }
  }

  // Check if first photo and update project status per D-20
  const { data: project } = await supabase
    .from('projects')
    .select('status')
    .eq('id', projectId)
    .single()

  if (project && (project.status === 'draft' || project.status === 'recording')) {
    const { count } = await supabase
      .from('photos')
      .select('*', { count: 'exact', head: true })
      .eq('project_id', projectId)

    if (count === 1) {
      await supabase
        .from('projects')
        .update({ status: 'photos_added' })
        .eq('id', projectId)
    }
  }

  // Log activity
  await supabase.from('estimate_activity').insert({
    project_id: projectId,
    company_id: companyId,
    event_type: 'photo_added',
    metadata: { sort_order: sortOrder },
  })

  revalidatePath(`/projects/${projectId}`)
  return { data: photo as Photo }
}

/**
 * Server-side upload for a job-site photo. The caller (photo-drop-zone.tsx /
 * capture-recorder.tsx) still does its OWN client-side canvas resize/compress
 * first (crucial for upload speed on a job-site cellular connection — this
 * does NOT change) and hands off the already-small compressed blob here for
 * a WebP re-encode (sharp only runs server-side) before it's stored.
 */
export async function uploadProjectPhoto(
  projectId: string,
  formData: FormData,
  sortOrder: number,
  uploadId?: string,
) {
  const ctx = await getAuthContext(false)
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  const file = formData.get('file')
  if (!(file instanceof File) || file.size === 0) return { error: 'No file provided.' }
  if (file.size > JOB_PHOTO_MAX_INPUT_BYTES) return { error: 'This photo is too large to process.' }

  if (uploadId !== undefined && (typeof uploadId !== 'string' || !CAPTURE_UPLOAD_ID.test(uploadId))) {
    return { error: 'Invalid photo upload ID.' }
  }
  const captureId = uploadId ? capturePhotoId(company.id, projectId, uploadId) : undefined
  const { data: project } = await supabase.from('projects').select('id').eq('id', projectId).eq('company_id', company.id).maybeSingle()
  if (!project) return { error: 'Project not found.' }
  if (captureId) {
    const { data: existing, error } = await findCapturePhoto(supabase, company.id, projectId, captureId)
    if (error) return { error: 'Failed to check photo upload. Please try again.' }
    if (existing) {
      if (!isCaptureStoragePath(existing.storage_path, company.id, projectId, captureId)) return { error: 'Photo upload ID conflict.' }
      return { data: existing as Photo }
    }
  }

  const policy = await getJobPhotoPolicy(company.id).catch(() => null)
  if (!policy) return { error: 'Photo access is temporarily unavailable. Please try again.' }
  const trial = policy.tier === 'trial'
  if (!policy.allowed || (trial && !captureId)) return { error: PHOTO_PLAN_REQUIRED, code: 'photo_plan_required' }
  if (trial) {
    const billingDenied = await billingCreateDenied(company.id, 'estimate')
    if (billingDenied) return billingDenied
  }

  let webpBuffer: Buffer
  try {
    webpBuffer = await normalizeJobPhoto(Buffer.from(await file.arrayBuffer()), policy.maxEdge, policy.maxBytes)
  } catch {
    return { error: 'Failed to process photo' }
  }
  const id = captureId ?? crypto.randomUUID()
  const storagePath = captureId
    ? `${captureStoragePrefix(company.id, projectId, captureId)}${createHash('sha256').update(webpBuffer).digest('hex')}.webp`
    : `${company.id}/${projectId}/${id}.webp`
  const svc = requireServiceClient()
  const tierCap = await getTierPhotoCap(supabase, company.id)
  const projectLimit = Math.min(MAX_PHOTOS_PER_PROJECT, tierCap?.max ?? MAX_PHOTOS_PER_PROJECT,
    trial ? policy.maxTrialPhotos : MAX_PHOTOS_PER_PROJECT)
  const reservation = await svc.rpc('reserve_job_photo_upload', {
    p_photo_id: id, p_company_id: company.id, p_project_id: projectId, p_storage_path: storagePath,
    p_storage_bytes: webpBuffer.length, p_company_limit: policy.storageBytes, p_project_limit: projectLimit,
    p_trial_capture: trial,
  })
  if (reservation.data !== 'reserved') {
    if (reservation.data === 'project_limit' || reservation.data === 'storage_limit') {
      return { error: 'Your photo storage limit has been reached.', code: 'photo_storage_limit' }
    }
    return { error: 'Could not reserve the photo upload. Please try again.' }
  }

  async function releaseReservation() {
    await svc.from('job_photo_upload_reservations').delete().eq('company_id', company.id).eq('photo_id', id)
  }
  // Only the authorized server upload can write objects in the photos bucket.
  const storage = serverStorage(svc)
  try {
    await storage.upload('photos', storagePath, webpBuffer, { contentType: 'image/webp', upsert: !!captureId })
  } catch {
    // A transport failure can hide a completed write. Hold the reservation
    // until the object is confirmed removed or the lease expires.
    try {
      await storage.delete('photos', storagePath)
      await releaseReservation()
    } catch { /* deferred to orphan cleanup */ }
    return { error: 'Failed to upload photo.' }
  }

  const saved = await savePhoto(supabase, company.id, projectId, storagePath, sortOrder, captureId, {
    id, bytes: webpBuffer.length, trial,
  })
  if (saved.data) {
    await releaseReservation()
  } else {
    try {
      const { data: existing, error } = await findCapturePhoto(supabase, company.id, projectId, id)
      if (error) return saved
      if (existing?.storage_path !== storagePath) await storage.delete('photos', storagePath)
      await releaseReservation()
    } catch { /* best-effort cleanup of an unreferenced object */ }
  }
  return saved
}

/** Remove a capture upload even when its original action reply was lost. */
export async function removeCapturePhoto(projectId: string, uploadId: string) {
  const ctx = await getAuthContext(false)
  if ('error' in ctx) return { error: ctx.error }
  if (typeof uploadId !== 'string' || !CAPTURE_UPLOAD_ID.test(uploadId)) return { error: 'Invalid photo upload ID.' }
  const { supabase, company } = ctx
  const id = capturePhotoId(company.id, projectId, uploadId)
  // Record cancellation before looking for the row. A late insert checks the
  // same durable fence, so an absent row is safe even after a lost reply.
  try {
    const { error: cancellationError } = await supabase.from('capture_photo_cancellations').upsert({
      company_id: company.id, project_id: projectId, photo_id: id,
    }, { onConflict: 'project_id,company_id,photo_id', ignoreDuplicates: true })
    if (cancellationError) return { error: 'Failed to save photo removal. Please try again.' }
    const { data, error } = await findCapturePhoto(supabase, company.id, projectId, id)
    if (error) return { error: 'Failed to check photo removal. Please try again.' }
    if (!data) return { data: true }
    if (!isCaptureStoragePath(data.storage_path, company.id, projectId, id)) return { error: 'Photo upload ID conflict.' }
    return await deletePhoto(id, projectId)
  } catch {
    return { error: 'Failed to save photo removal. Please try again.' }
  }
}

export async function updatePhotoCaption(photoId: string, caption: string) {
  const ctx = await getAuthContext(false)
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  const { error } = await supabase
    .from('photos')
    .update({ caption })
    .eq('id', photoId)
    .eq('company_id', company.id)

  if (error) return { error: 'Failed to update caption' }

  return { data: true }
}

export async function deletePhoto(photoId: string, expectedProjectId?: string) {
  const ctx = await getAuthContext(false)
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  // Get photo for storage_path and project_id
  const query = supabase
    .from('photos')
    .select('storage_path, project_id')
    .eq('id', photoId)
    .eq('company_id', company.id)
  const { data: photo, error: lookupError } = expectedProjectId
    ? await query.eq('project_id', expectedProjectId).maybeSingle()
    : await query.single()

  if (expectedProjectId && lookupError) return { error: 'Failed to look up photo for removal' }
  if (!photo) return expectedProjectId ? { data: true } : { error: 'Photo not found' }

  // Security-hardening S3 (audit finding B / fix-pack F2, finding #9):
  // addPhotoToEstimate/removePhotoFromEstimate already refuse to touch a
  // locked/signed estimate's photo set, but this path deletes the photos row
  // directly — which cascades through estimate_photos and would silently
  // change what a signed estimate's share page/PDF renders. Block deletion
  // when ANY estimate this photo is currently attached to is locked/signed,
  // using the SAME two-part predicate as assertPhotoMutationAllowed
  // (lib/actions/estimate-photo.ts): isEstimateLocked (client_response;
  // lock-at-acceptance, sending alone does not lock) OR an existing estimate_signatures row (the sign route
  // inserts the signature BEFORE respondToEstimate and swallows a respond
  // failure, so a signature can exist while client_response is still null).
  const { data: attachedRows } = await supabase
    .from('estimate_photos')
    .select('estimate_id')
    .eq('photo_id', photoId)

  for (const row of attachedRows ?? []) {
    const estimateId = row.estimate_id as string

    const { data: estimate } = await supabase
      .from('estimates')
      .select('client_response')
      .eq('id', estimateId)
      .single()

    const { data: signatureRows } = await supabase
      .from('estimate_signatures')
      .select('id')
      .eq('estimate_id', estimateId)
      .limit(1)
    const hasSignature = !!signatureRows && signatureRows.length > 0

    if (isEstimateLocked(estimate) || hasSignature) {
      return { error: ESTIMATE_LOCKED_ERROR }
    }
  }

  // Delete from Storage photos bucket
  // Phase 188 (PROV-01): serverStorage() honors the server-wide provider
  // selection. In Supabase mode this is byte-identical to the prior Supabase-only factory call
  // — same user-scoped client, same storage.objects RLS. In R2 mode the client
  // is ignored and that RLS layer does not exist, so getAuthContext()'s
  // assertWritable() + getActiveCompanyId() company-membership check above is
  // the sole authorization gate for this object.
  try {
    await serverStorage(supabase).delete('photos', photo.storage_path)
  } catch {
    return { error: 'Failed to delete photo file' }
  }

  // Project thumbnails: when this photo is the picked cover, the project goes
  // back to automatic once the row is gone. Looked up BEFORE the delete: the FK
  // nulls projects.cover_photo_id and would hide the link.
  const coveredProject = await findProjectCoveredByPhoto(supabase, company.id, photoId)

  // Delete DB row
  const deletion = supabase.from('photos').delete().eq('id', photoId)
  const { error: dbError } = expectedProjectId
    ? await deletion.eq('company_id', company.id).eq('project_id', expectedProjectId)
    : await deletion

  if (dbError) return { error: 'Failed to delete photo' }

  if (coveredProject) {
    await releaseCoverOfDeletedPhoto(supabase, company.id, coveredProject)
    revalidatePath('/projects')
    revalidatePath('/dashboard')
  }

  revalidatePath(`/projects/${photo.project_id}`)
  return { data: true }
}

export async function reorderPhotos(photoIds: string[]) {
  const ctx = await getAuthContext(false)
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  // Update sort_order for each photo in parallel
  const updates = photoIds.map((id, index) =>
    supabase
      .from('photos')
      .update({ sort_order: index })
      .eq('id', id)
      .eq('company_id', company.id)
  )

  const results = await Promise.all(updates)
  const failed = results.find((r) => r.error)

  if (failed?.error) return { error: 'Failed to reorder photos' }

  return { data: true }
}
