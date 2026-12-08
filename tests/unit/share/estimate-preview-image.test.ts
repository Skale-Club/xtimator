import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  hasAccess: vi.fn(),
  logo: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/app/estimate/[token]/public-data', () => ({ hasPublicEstimateAccess: mocks.hasAccess }))
vi.mock('@/lib/pdf/resolve-pdf-logo', () => ({ resolvePdfLogo: mocks.logo }))

import { buildEstimatePreviewCard } from '@/lib/share/estimate-preview-image'
import type { ShareEstimateData, ShareLockCheck } from '@/lib/queries/share'

function openLock(language: 'en' | 'pt' | 'es' = 'en', passwordHash: string | null = null): ShareLockCheck {
  return {
    status: 'ok',
    language,
    passwordHash,
    shareToken: 'share-token',
    branding: { companyName: 'Acme Roofing', logoUrl: '/storage/logos/acme/logo.webp', brandColor: '#112233' },
  } as ShareLockCheck
}

function estimateData(projectName: string): ShareEstimateData {
  return {
    estimate: {
      language: 'pt',
      project: { name: projectName, project_type: null },
      company: { name: 'Acme Roofing', logo_url: '/storage/logos/acme/logo.webp', brand_primary_color: '#aa0000' },
    },
  } as unknown as ShareEstimateData
}

describe('estimate link-preview card', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.logo.mockResolvedValue('data:image/png;base64,AA==')
  })

  it('leads with the estimate name and the sender branding for an open link', async () => {
    mocks.hasAccess.mockResolvedValue(true)
    const card = await buildEstimatePreviewCard(openLock(), async () => estimateData('Kitchen Remodel'))

    expect(card).toEqual({
      label: 'Orçamento',
      title: 'Kitchen Remodel',
      companyName: 'Acme Roofing',
      logo: 'data:image/png;base64,AA==',
      brandColor: '#aa0000',
    })
  })

  it('never reads the estimate behind a password: company branding only', async () => {
    mocks.hasAccess.mockResolvedValue(false)
    const load = vi.fn()
    const card = await buildEstimatePreviewCard(openLock('es', 'hash'), load)

    expect(load).not.toHaveBeenCalled()
    expect(card.title).toBe('Presupuesto protegido')
    expect(card.companyName).toBe('Acme Roofing')
    expect(card.brandColor).toBe('#112233')
  })

  it('shows a neutral card for a missing or expired link', async () => {
    const load = vi.fn()
    const missing = await buildEstimatePreviewCard({ status: 'missing' }, load)
    const expired = await buildEstimatePreviewCard({ status: 'expired', language: 'pt' }, load)

    expect(load).not.toHaveBeenCalled()
    expect(missing).toMatchObject({ title: 'Estimate', companyName: null, logo: null })
    expect(expired).toMatchObject({ title: 'Orçamento', companyName: null, logo: null })
  })

  it('falls back to the company line when the project has no name and ignores a bad color', async () => {
    mocks.hasAccess.mockResolvedValue(true)
    const data = estimateData('  ')
    ;(data.estimate.company as { brand_primary_color: string | null }).brand_primary_color = 'red; x'
    const card = await buildEstimatePreviewCard(openLock(), async () => data)

    expect(card.title).toBe('Orçamento de Acme Roofing')
    expect(card.brandColor).toMatch(/^#[0-9a-f]{6}$/i)
  })
})
