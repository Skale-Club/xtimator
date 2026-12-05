import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ from: vi.fn(), admin: vi.fn(), audit: vi.fn(), revalidate: vi.fn() }))

vi.mock('@/lib/supabase/service', () => ({ requireServiceClient: () => ({ from: db.from }) }))
vi.mock('@/lib/auth/admin-context', () => ({ requireAdmin: db.admin }))
vi.mock('@/lib/admin/audit-log', () => ({ logAdminAction: db.audit }))
vi.mock('next/cache', () => ({ revalidatePath: db.revalidate }))

import { canUseManualEstimates, getPlanFeatures, getJobPhotoPolicy, getWhatsAppPlan, planFeaturesSchema } from '@/lib/billing/plan-features'
import { savePlanFeatures } from '@/app/admin/integrations/plan-features-actions'

const settings = planFeaturesSchema.parse({
  free: { manualEstimates: false },
  trial: { manualEstimates: true },
  pro: { manualEstimates: true },
  business: { manualEstimates: false },
})

describe('WhatsApp plan access', () => {
  it('uses Trial and live Pro by default while leaving the metered pilot configurable', async () => {
    await expect(getWhatsAppPlan('co')).resolves.toMatchObject({ allowed: false, metered: false })
    readLots.mockResolvedValue({ data: [{ remaining: 1 }], error: null })
    await expect(getWhatsAppPlan('co')).resolves.toMatchObject({ allowed: true, signupOnly: true, messageCredits: 1 })
    readCompany.mockResolvedValue({ data: { tier: 'pro', stripe_subscription_id: 'sub', stripe_subscription_status: 'active' } })
    readSettings.mockResolvedValue({ data: { metadata: { ...settings, whatsappCreditMetering: true, whatsappMessageCredits: 3 } } })
    await expect(getWhatsAppPlan('co')).resolves.toEqual({ allowed: true, signupOnly: false, metered: true, messageCredits: 3, byok: false })
    readCompany.mockResolvedValue({ data: { tier: 'business', stripe_subscription_id: 'sub', stripe_subscription_status: 'active' } })
    await expect(getWhatsAppPlan('co')).resolves.toMatchObject({ allowed: false })
  })
})

const readSettings = vi.fn()
const readCompany = vi.fn()
const readLots = vi.fn()
const upsert = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  readSettings.mockResolvedValue({ data: { metadata: settings }, error: null })
  readCompany.mockResolvedValue({ data: { tier: 'free', credit_debt: 0 }, error: null })
  readLots.mockResolvedValue({ data: [], error: null })
  upsert.mockResolvedValue({ error: null })
  db.admin.mockResolvedValue({ userId: 'admin', email: 'admin@example.com' })
  db.from.mockImplementation((table: string) => {
    switch (table) {
      case 'platform_integrations':
        return { select: () => ({ eq: () => ({ maybeSingle: readSettings }) }), upsert }
      case 'companies':
        return { select: () => ({ eq: () => ({ single: readCompany }) }) }
      case 'credit_lots':
        return { select: () => ({ eq: () => ({ eq: () => ({ or: readLots }) }) }) }
      default:
        throw new Error(`Unexpected table: ${table}`)
    }
  })
})

describe('manual estimate permissions', () => {
  it('defaults to enabling manual estimates on older installations without a settings row', async () => {
    readSettings.mockResolvedValue({ data: null, error: null })
    await expect(canUseManualEstimates('co')).resolves.toBe(true)
    expect(readCompany).not.toHaveBeenCalled()
  })

  it('applies a policy edit without caching the earlier permission', async () => {
    await expect(canUseManualEstimates('co')).resolves.toBe(false)
    readSettings.mockResolvedValue({ data: { metadata: { ...settings, free: { manualEstimates: true } } } })
    await expect(canUseManualEstimates('co')).resolves.toBe(true)
  })

  it('uses the introductory allowance only while it remains spendable', async () => {
    readLots.mockResolvedValue({ data: [{ remaining: 2 }], error: null })
    await expect(canUseManualEstimates('co')).resolves.toBe(true)
    expect(readLots).toHaveBeenCalledWith(expect.stringContaining('expires_at.gt.'))
    readCompany.mockResolvedValue({ data: { tier: 'free', credit_debt: 2 }, error: null })
    await expect(canUseManualEstimates('co')).resolves.toBe(false)
  })

  it('uses the live subscription tier and falls back to Free on cancellation', async () => {
    for (const [tier, status, allowed] of [
      ['pro', 'active', true],
      ['business', 'active', false],
      ['pro', 'past_due', true],
      ['pro', 'canceled', false],
    ] as const) {
      readCompany.mockResolvedValue({ data: { tier, stripe_subscription_id: 'sub', stripe_subscription_status: status } })
      await expect(canUseManualEstimates('co')).resolves.toBe(allowed)
    }
  })

  it('reports a failed configuration read instead of granting access', async () => {
    readSettings.mockResolvedValue({ error: { message: 'offline' } })
    await expect(getPlanFeatures()).rejects.toThrow(/temporarily unavailable/)
  })

  it('applies trial photo settings only while the introductory allowance is spendable', async () => {
    readLots.mockResolvedValueOnce({ data: [{ remaining: 1 }], error: null })
    await expect(getJobPhotoPolicy('co')).resolves.toMatchObject({ allowed: true, tier: 'trial', maxTrialPhotos: 5 })
    await expect(getJobPhotoPolicy('co')).resolves.toMatchObject({ allowed: false, tier: 'free' })
  })
})

describe('plan access admin save', () => {
  it('writes only the plan features row and audits the update', async () => {
    await expect(savePlanFeatures(settings)).resolves.toBe(true)
    expect(db.from).toHaveBeenCalledExactlyOnceWith('platform_integrations')
    expect(upsert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ provider: 'plan_features', metadata: settings, updated_by: 'admin' }),
      { onConflict: 'provider' },
    )
    expect(db.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'plan_features.save' }))
  })

  it('rejects settings from a non-admin and invalid input before any write', async () => {
    db.admin.mockRejectedValueOnce(new Error('Forbidden'))
    await expect(savePlanFeatures(settings)).rejects.toThrow('Forbidden')
    await expect(savePlanFeatures({ ...settings, free: { manualEstimates: 'true' } })).resolves.toBe(false)
    expect(upsert).not.toHaveBeenCalled()
  })
})
