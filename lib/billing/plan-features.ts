import 'server-only'

import { z } from 'zod'
import { requireServiceClient } from '@/lib/supabase/service'
import { isTopupEligible } from './topup-eligibility'

export const PLAN_FEATURES_PROVIDER = 'plan_features'

function planSchema(mcpDefault: boolean, photosDefault: boolean, storageBytes: number, whatsappDefault = false) {
  return z.strictObject({
    manualEstimates: z.boolean(),
    mcp: z.boolean().default(mcpDefault),
    jobPhotos: z.boolean().default(photosDefault),
    whatsapp: z.boolean().default(whatsappDefault),
    photoStorageBytes: z.number().int().min(0).max(50_000_000_000).default(storageBytes),
  })
}

export const planFeaturesSchema = z.strictObject({
  free: planSchema(false, false, 25_000_000),
  trial: planSchema(false, true, 6_000_000, true),
  pro: planSchema(true, true, 500_000_000, true),
  business: planSchema(true, true, 2_000_000_000),
  trialPhotosPerProject: z.number().int().min(1).max(20).default(5),
  photoMaxEdge: z.number().int().min(800).max(4_000).default(2_000),
  photoMaxBytes: z.number().int().min(100_000).max(2_000_000).default(500_000),
  whatsappCreditMetering: z.boolean().default(false),
  whatsappMessageCredits: z.number().int().min(1).max(100).default(1),
})

export type PlanFeatures = z.infer<typeof planFeaturesSchema>
export type PlanCapability = 'manualEstimates' | 'mcp' | 'jobPhotos' | 'whatsapp'
const PLAN_TIERS = ['free', 'trial', 'pro', 'business'] as const
type PlanTier = typeof PLAN_TIERS[number]

const DEFAULT_PLAN_FEATURES = planFeaturesSchema.parse({
  free: { manualEstimates: true }, trial: { manualEstimates: true },
  pro: { manualEstimates: true }, business: { manualEstimates: true },
})

export async function getPlanFeatures(): Promise<PlanFeatures> {
  const { data, error } = await requireServiceClient()
    .from('platform_integrations')
    .select('metadata')
    .eq('provider', PLAN_FEATURES_PROVIDER)
    .maybeSingle()
  if (error) throw new Error('Plan access settings are temporarily unavailable')
  if (!data) return DEFAULT_PLAN_FEATURES
  return planFeaturesSchema.parse(data.metadata)
}

export async function hasPlanCapability(companyId: string, capability: PlanCapability): Promise<boolean> {
  const features = await getPlanFeatures()
  const defaultAccess = features.free[capability]
  if (PLAN_TIERS.every((tier) => features[tier][capability] === defaultAccess)) return defaultAccess
  const { tier } = await resolveCompanyPlan(companyId, features.trial[capability] !== defaultAccess)
  return features[tier][capability]
}

async function resolveCompanyPlan(companyId: string, includeTrial: boolean): Promise<{ tier: PlanTier; byok: boolean }> {
  const db = requireServiceClient()
  const { data: company, error } = await db.from('companies')
    .select('tier, stripe_subscription_status, stripe_subscription_id, credit_debt, byok_enabled')
    .eq('id', companyId)
    .single()
  if (error || !company) throw new Error('Company plan is temporarily unavailable')

  const { stripe_subscription_id: subscriptionId, stripe_subscription_status: status } = company
  const tier: unknown = company.tier
  const byok = company.byok_enabled === true
  if ((tier === 'pro' || tier === 'business') && subscriptionId && isTopupEligible(tier, status, subscriptionId)) {
    return { tier, byok }
  }
  if (!includeTrial) return { tier: 'free', byok }

  const { data: lots, error: lotError } = await db.from('credit_lots')
    .select('remaining')
    .eq('company_id', companyId)
    .eq('source', 'signup')
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
  if (lotError || !lots) throw new Error('Trial allowance is temporarily unavailable')
  const signupBalance = lots.reduce((total, lot) => total + lot.remaining, 0)
  return { tier: signupBalance > (company.credit_debt ?? 0) ? 'trial' : 'free', byok }
}

export function canUseManualEstimates(companyId: string): Promise<boolean> {
  return hasPlanCapability(companyId, 'manualEstimates')
}

export async function getJobPhotoPolicy(companyId: string, admittedTrial = false) {
  const features = await getPlanFeatures()
  const { tier: currentTier } = await resolveCompanyPlan(companyId, true)
  const tier = admittedTrial && currentTier === 'free' ? 'trial' : currentTier
  return {
    allowed: features[tier].jobPhotos,
    tier,
    maxBytes: features.photoMaxBytes,
    maxEdge: features.photoMaxEdge,
    storageBytes: features[tier].photoStorageBytes,
    maxTrialPhotos: features.trialPhotosPerProject,
  }
}

export async function getWhatsAppPlan(companyId: string) {
  const features = await getPlanFeatures()
  const { tier, byok } = await resolveCompanyPlan(companyId, true)
  return {
    allowed: features[tier].whatsapp,
    signupOnly: tier === 'trial',
    metered: features.whatsappCreditMetering,
    messageCredits: features.whatsappMessageCredits,
    byok,
  }
}
