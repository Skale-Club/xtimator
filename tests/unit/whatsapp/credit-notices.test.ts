import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  planFeatures: vi.fn(),
  inngestSend: vi.fn(),
  phone: vi.fn(),
  prefs: vi.fn(),
  platform: vi.fn(),
  service: vi.fn(),
  metaStatus: vi.fn(),
  rolloutAllowed: vi.fn(),
  ownerLanguage: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/billing/plan-features', () => ({ getPlanFeatures: mocks.planFeatures }))
vi.mock('@/lib/inngest/client', () => ({ inngest: { send: mocks.inngestSend } }))
vi.mock('@/lib/notifications/owner-phone', () => ({ resolveOwnerPhone: mocks.phone }))
vi.mock('@/lib/notifications/preferences', () => ({ readUserPreferences: mocks.prefs }))
vi.mock('@/lib/platform-config', () => ({ getWhatsAppPlatformConfig: mocks.platform }))
vi.mock('@/lib/whatsapp/meta-templates-client', () => ({ getMetaTemplateStatus: mocks.metaStatus }))
vi.mock('@/lib/whatsapp/outbound-guard', () => ({ isWhatsAppRolloutRecipientAllowed: mocks.rolloutAllowed }))
vi.mock('@/lib/whatsapp/owner-language', () => ({ resolveOwnerLanguage: mocks.ownerLanguage }))
vi.mock('@/lib/supabase/service', () => ({ requireServiceClient: mocks.service }))

import {
  getApprovedWhatsAppCreditTemplate,
  hasWhatsAppCreditNoticeConsent,
  queueWhatsAppCreditNotice,
} from '@/lib/whatsapp/credit-notices'

const companyId = 'company-1'
const userId = 'owner-1'

function registry(rows: unknown[], error: unknown = null) {
  const filters: Record<string, unknown> = {}
  const query = {
    select: () => query,
    eq: (key: string, value: unknown) => { filters[key] = value; return query },
    in: (_key: string, _values: unknown[]) => query,
    order: () => query,
    limit: () => query,
    maybeSingle: async () => ({ data: { user_id: userId }, error }),
    single: async () => ({ data: { name: 'Northstar Plumbing' }, error }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error }).then(resolve),
  }
  const svc = { from: vi.fn(() => query) }
  mocks.service.mockReturnValue(svc)
  return { svc, filters }
}

function approvedRow(language_code: string, meta_template_id = '12345', extra = {}) {
  return {
    template_name: 'owner_credit_balance_low', language_code, meta_template_id,
    status: 'approved', variables_schema: [{}, {}], quick_reply_count: 0, ...extra,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.planFeatures.mockResolvedValue({ whatsappCreditMetering: true })
  mocks.inngestSend.mockResolvedValue({ ids: ['event'] })
  mocks.phone.mockResolvedValue('+15551234567')
  mocks.prefs.mockResolvedValue({ whatsapp_opt_in_at: '2026-12-01T00:00:00Z', categories: { billing: { whatsapp: true } } })
  mocks.platform.mockResolvedValue({ accessToken: 'mock-token' })
  mocks.metaStatus.mockResolvedValue({ ok: true, result: { status: 'APPROVED', category: 'UTILITY' } })
  mocks.rolloutAllowed.mockReturnValue(true)
  mocks.ownerLanguage.mockResolvedValue('pt')
  registry([])
})

describe('credit notice template resolution', () => {
  it('requires the exact approved event template, a two-variable schema, and Meta UTILITY approval', async () => {
    registry([approvedRow('pt_BR')])
    await expect(getApprovedWhatsAppCreditTemplate('low', 'pt', ['Empresa', '150']))
      .resolves.toEqual({ name: 'owner_credit_balance_low', languageCode: 'pt_BR', bodyVariables: ['Empresa', '150'] })
    expect(mocks.metaStatus).toHaveBeenCalledWith('12345', 'mock-token', { includeCategory: true })

    mocks.metaStatus.mockResolvedValueOnce({ ok: true, result: { status: 'APPROVED', category: 'MARKETING' } })
    await expect(getApprovedWhatsAppCreditTemplate('low', 'pt', ['Empresa', '150'])).resolves.toBeNull()
  })

  it('falls back to an approved English variant when the requested locale is unavailable', async () => {
    registry([approvedRow('en_US')])
    await expect(getApprovedWhatsAppCreditTemplate('low', 'es', ['Empresa', '150']))
      .resolves.toEqual({ name: 'owner_credit_balance_low', languageCode: 'en_US', bodyVariables: ['Empresa', '150'] })
  })

  it('rejects disabled, malformed or unapproved rows', async () => {
    registry([approvedRow('pt_BR', '12345', { quick_reply_count: 1 })])
    await expect(getApprovedWhatsAppCreditTemplate('low', 'pt', ['Empresa', '150'])).resolves.toBeNull()
    registry([approvedRow('pt_BR')])
    await expect(getApprovedWhatsAppCreditTemplate('low', 'pt', ['Empresa'])).resolves.toBeNull()
    expect(mocks.metaStatus).not.toHaveBeenCalled()
  })
})

describe('credit notice consent and queueing', () => {
  it('requires recorded consent and honors the billing WhatsApp opt-out', async () => {
    expect(await hasWhatsAppCreditNoticeConsent(userId)).toBe(true)
    mocks.prefs.mockResolvedValueOnce({ whatsapp_opt_in_at: null, categories: { billing: { whatsapp: true } } })
    expect(await hasWhatsAppCreditNoticeConsent(userId)).toBe(false)
    mocks.prefs.mockResolvedValueOnce({ whatsapp_opt_in_at: '2026-12-01', categories: { billing: { whatsapp: false } } })
    expect(await hasWhatsAppCreditNoticeConsent(userId)).toBe(false)
  })

  it('does not enqueue when opted out', async () => {
    mocks.prefs.mockResolvedValue({ whatsapp_opt_in_at: '2026-12-01', categories: { billing: { whatsapp: false } } })
    const { svc } = registry([])
    await queueWhatsAppCreditNotice(companyId, 'low', 150, 'grant-window')
    expect(svc.from).toHaveBeenCalledTimes(1)
    expect(mocks.inngestSend).not.toHaveBeenCalled()
    expect(mocks.phone).not.toHaveBeenCalled()
  })

  it('queues the actual ordered company and remaining-credit strings with a retry-stable event id', async () => {
    registry([])
    await queueWhatsAppCreditNotice(companyId, 'low', 150, 'grant-window')
    await queueWhatsAppCreditNotice(companyId, 'low', 150, 'grant-window')
    const first = mocks.inngestSend.mock.calls[0][0]
    const second = mocks.inngestSend.mock.calls[1][0]
    expect(first.id).toBe('wa-credit-low-company-1-grant-window')
    expect(second.id).toBe(first.id)
    expect(first.data.variables).toEqual(['Northstar Plumbing', '150'])
    expect(first.data).toMatchObject({
      templateName: 'owner_credit_balance_low', eventType: 'quota.80pct',
      languageCode: 'pt_BR', ownerLanguage: 'pt', creditNotice: 'low',
    })
  })
})
