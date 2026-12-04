import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createServiceClient } from '@/lib/supabase/service'
import {
  getSaasSalesAvailability, parseSaasSalesConfig, resolveSaasSalesAvailability,
} from '@/lib/billing/saas-sales'

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))

const company = '4aacd246-88ea-45a9-ae1a-c29ff9efa981'
const other = '0d83b744-5bd8-4b44-b588-29835c8cfb81'
const maybeSingle = vi.fn()

beforeEach(() => {
  maybeSingle.mockReset()
  vi.mocked(createServiceClient).mockReturnValue({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
  } as never)
})

describe('SaaS sales eligibility', () => {
  it.each([null, {}, { mode: 'typo', pilotCompanyIds: [company] }, { mode: 'open', pilotCompanyIds: [false] }])(
    'defaults missing or invalid config to closed: %o',
    (metadata) => {
      expect(resolveSaasSalesAvailability(parseSaasSalesConfig(metadata), company)).toEqual({
        mode: 'closed', canPurchase: false,
      })
    },
  )

  it('allows only the company IDs selected for pilot and normalizes their casing', () => {
    const config = parseSaasSalesConfig({ mode: 'pilot', pilotCompanyIds: [company, company.toUpperCase()] })
    expect(config.pilotCompanyIds).toEqual([company])
    expect(resolveSaasSalesAvailability(config, company).canPurchase).toBe(true)
    expect(resolveSaasSalesAvailability(config, other).canPurchase).toBe(false)
  })

  it('rereads the current mode for every authorization and fails closed on DB errors', async () => {
    maybeSingle.mockResolvedValueOnce({ data: { metadata: { mode: 'open', pilotCompanyIds: [] } } })
      .mockResolvedValueOnce({ data: null, error: { message: 'database offline' } })
    expect(await getSaasSalesAvailability(company)).toEqual({ mode: 'open', canPurchase: true })
    expect(await getSaasSalesAvailability(company)).toEqual({ mode: 'closed', canPurchase: false })
  })
})
