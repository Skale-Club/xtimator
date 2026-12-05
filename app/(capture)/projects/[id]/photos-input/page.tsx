import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getAuthClaims } from '@/lib/queries/auth'
import { getActiveCompany } from '@/lib/queries/active-company'
import { getProjectById } from '@/lib/queries/project'
import { getJobPhotoPolicy } from '@/lib/billing/plan-features'
import { PhotosInputClient } from './photos-input-client'

export default async function PhotosInputPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const claims = await getAuthClaims()
  if (!claims) notFound()
  const company = await getActiveCompany()
  if (!company) notFound()

  const supabase = await createClient()
  const project = await getProjectById(supabase, id)
  if (!project || project.company_id !== company.id) notFound()

  const policy = await getJobPhotoPolicy(company.id).catch(() => null)
  const trialPhotoLimit = policy?.tier === 'trial' ? policy.maxTrialPhotos : undefined
  let photosAllowed = policy?.allowed === true
  if (photosAllowed && trialPhotoLimit !== undefined) {
    const { data: estimate, error } = await supabase.from('estimates').select('id')
      .eq('company_id', company.id).eq('project_id', id).eq('is_current', true).limit(1).maybeSingle()
    photosAllowed = !error && !estimate
  }
  return <PhotosInputClient project={project} companyId={company.id} photosAllowed={photosAllowed}
    trialPhotoLimit={trialPhotoLimit} />
}
