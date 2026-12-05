import 'server-only'

import { getEstimatedCredits } from '@/lib/billing/estimated-credits'
import { requireServiceClient } from '@/lib/supabase/service'

type EstimateAttempt = { companyId: string; projectId: string; attemptId: string }

export async function claimTrialPhotoEstimate({ companyId, projectId, attemptId }: EstimateAttempt) {
  const client = requireServiceClient()
  const { data, error } = await client.rpc('claim_trial_photo_estimate', {
    p_company_id: companyId,
    p_project_id: projectId,
    p_attempt_id: attemptId,
    p_credits: await getEstimatedCredits('estimate'),
  })
  if (error) throw new Error('Could not check the trial estimate allowance', { cause: error })
  if (data === 'busy' || data === 'credits' || data === 'trial' || data === 'standard') return data
  throw new Error('Unexpected trial estimate admission result')
}

export async function releaseTrialPhotoEstimate({ companyId, projectId, attemptId }: EstimateAttempt) {
  const { error } = await requireServiceClient().from('trial_photo_estimate_runs').delete()
    .eq('company_id', companyId).eq('project_id', projectId).eq('attempt_id', attemptId)
  if (error) throw new Error('Could not release the trial estimate allowance', { cause: error })
}

export async function authorizeTrialPhotoEstimate(attempt: EstimateAttempt): Promise<boolean> {
  const result = await claimTrialPhotoEstimate(attempt)
  if (result === 'busy') throw new Error('Another trial estimate is already in progress.')
  if (result === 'credits') throw new Error('Not enough introductory credits to start an estimate.')
  return result === 'trial'
}
