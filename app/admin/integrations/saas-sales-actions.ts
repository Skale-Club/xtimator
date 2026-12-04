'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/auth/admin-context'
import { requireServiceClient } from '@/lib/supabase/service'
import { SAAS_SALES_CONFIG_PROVIDER, saasSalesConfigSchema } from '@/lib/billing/saas-sales'
import { logAdminAction } from '@/lib/admin/audit-log'

export async function saveSaasSalesConfig(input: unknown): Promise<{ ok: boolean; message: string }> {
  const admin = await requireAdmin()
  const parsed = saasSalesConfigSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: 'Choose a sales mode and enter up to 500 valid company IDs.' }
  }

  const svc = requireServiceClient()
  const { error } = await svc.from('platform_integrations').upsert({
    provider: SAAS_SALES_CONFIG_PROVIDER,
    ciphertext: null,
    iv: null,
    auth_tag: null,
    metadata: parsed.data,
    updated_at: new Date().toISOString(),
    updated_by: admin.userId,
  }, { onConflict: 'provider' })

  if (error) return { ok: false, message: 'Could not save the sales settings. Please try again.' }

  revalidatePath('/admin/integrations/billing')
  void logAdminAction({
    actorId: admin.userId,
    actorEmail: admin.email,
    action: 'saas_sales.save',
    targetType: 'billing_config',
    targetId: SAAS_SALES_CONFIG_PROVIDER,
    metadata: { mode: parsed.data.mode, pilotCompanyCount: parsed.data.pilotCompanyIds.length },
  })
  return { ok: true, message: 'Sales settings saved.' }
}
