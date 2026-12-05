'use server'

import { revalidatePath } from 'next/cache'
import { logAdminAction } from '@/lib/admin/audit-log'
import { requireAdmin } from '@/lib/auth/admin-context'
import { PLAN_FEATURES_PROVIDER, planFeaturesSchema } from '@/lib/billing/plan-features'
import { requireServiceClient } from '@/lib/supabase/service'

export async function savePlanFeatures(input: unknown): Promise<boolean> {
  const admin = await requireAdmin()
  const parsed = planFeaturesSchema.safeParse(input)
  if (!parsed.success) return false

  const { error } = await requireServiceClient().from('platform_integrations').upsert({
    provider: PLAN_FEATURES_PROVIDER,
    ciphertext: null,
    iv: null,
    auth_tag: null,
    metadata: parsed.data,
    updated_at: new Date().toISOString(),
    updated_by: admin.userId,
  }, { onConflict: 'provider' })
  if (error) return false

  revalidatePath('/admin/integrations/billing')
  revalidatePath('/', 'layout')
  await logAdminAction({
    actorId: admin.userId,
    actorEmail: admin.email,
    action: 'plan_features.save',
    targetType: 'billing_config',
    targetId: PLAN_FEATURES_PROVIDER,
    metadata: parsed.data,
  })
  return true
}
