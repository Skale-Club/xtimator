import 'server-only'

import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { SAAS_SALES_MODES, type SaasSalesConfig } from '@/lib/billing/saas-sales-shared'

export { SAAS_MANAGEMENT_PORTAL_UNAVAILABLE_MESSAGE, SAAS_SALES_CLOSED_MESSAGE } from '@/lib/billing/saas-sales-shared'

export const SAAS_SALES_CONFIG_PROVIDER = 'saas_sales'

export const saasSalesConfigSchema = z.object({
  mode: z.enum(SAAS_SALES_MODES),
  pilotCompanyIds: z.array(z.guid()).max(500).transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]),
})

const CLOSED: SaasSalesConfig = { mode: 'closed', pilotCompanyIds: [] }

export function parseSaasSalesConfig(value: unknown): SaasSalesConfig {
  const parsed = saasSalesConfigSchema.safeParse(value)
  return parsed.success ? parsed.data : CLOSED
}

export function resolveSaasSalesAvailability(config: SaasSalesConfig, companyId: string) {
  const { mode, pilotCompanyIds } = config
  return {
    mode,
    canPurchase: mode === 'open' || (mode === 'pilot' && pilotCompanyIds.includes(companyId.toLowerCase())),
  }
}

/** Each sales authorization reads the current control without a process cache. */
export async function getSaasSalesConfig(): Promise<SaasSalesConfig> {
  try {
    const svc = createServiceClient()
    if (!svc) return CLOSED

    const { data, error } = await svc
      .from('platform_integrations')
      .select('metadata')
      .eq('provider', SAAS_SALES_CONFIG_PROVIDER)
      .maybeSingle()
    if (error) throw error
    return parseSaasSalesConfig(data?.metadata)
  } catch {
    console.warn('[saas-sales] Unable to read the sales config; new purchases are closed.')
    return CLOSED
  }
}

export async function getSaasSalesAvailability(companyId: string) {
  return resolveSaasSalesAvailability(await getSaasSalesConfig(), companyId)
}
