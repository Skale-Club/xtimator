import { renderToReadableStream } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ProjectPage from '@/app/(app)/projects/[id]/page'
import LegacyEstimatePage from '@/app/(app)/projects/[id]/estimates/[estimateId]/page'

const {
  getProjectById,
  getEstimateById,
  getCurrentEstimate,
  getInvoicesByEstimateId,
  supabase,
} = vi.hoisted(() => ({
  getProjectById: vi.fn(),
  getEstimateById: vi.fn(),
  getCurrentEstimate: vi.fn(),
  getInvoicesByEstimateId: vi.fn().mockResolvedValue([]),
  supabase: { from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: null }) }) }) }) },
}))

vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('not found') },
  redirect: (href: string) => { throw new Error(href) },
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => supabase }))
vi.mock('@/lib/queries/project', () => ({
  getProjectById,
  getProjectActivity: async () => [],
  getProjectQuickStats: async () => ({}),
}))
vi.mock('@/lib/queries/estimate', () => ({
  getEstimateById,
  getCurrentEstimate,
  getProjectEstimates: async () => [],
}))
vi.mock('@/lib/queries/credit-pauses', () => ({ getPausedCaptures: async () => [] }))
vi.mock('@/lib/queries/recording', () => ({ getProjectRecordings: async () => [] }))
vi.mock('@/lib/queries/photo', () => ({ getProjectPhotos: async () => [] }))
vi.mock('@/lib/queries/invoice', () => ({ getInvoicesByEstimateId }))
vi.mock('@/lib/queries/price-book', () => ({ getPriceBookItems: async () => [] }))
vi.mock('@/lib/auth/platform-admin', () => ({ isPlatformAdmin: async () => false }))
vi.mock('@/lib/features/platform-feature-state', () => ({ getPlatformFeatureState: async () => ({}) }))
vi.mock('@/lib/entitlements-server', () => ({ getEntitlementsForTier: async () => ({ whatsappEnabled: false }) }))
vi.mock('@/lib/whatsapp/account-registry', () => ({ getWhatsAppAccountStatus: vi.fn() }))
vi.mock('@/components/workspace/editor-frame/workspace-skeleton-frame', () => ({
  WorkspaceSkeletonFrame: () => null,
  LegacyFrameOnly: () => null,
}))
vi.mock('@/components/workspace/project-workspace', () => ({
  ProjectWorkspace: ({ currentEstimate }: { currentEstimate: { id: string; is_current: boolean } }) => (
    <output data-current={currentEstimate.is_current}>{currentEstimate.id}</output>
  ),
}))

const PROJECT_ID = '0c64bb82-7123-451a-9025-4b3ced18c227'
const COMPANY_ID = '327773f8-988c-4e36-a4d1-3db6a9f83ef0'
const HISTORICAL_ID = 'c867b563-39fb-41d7-a444-945cb97a5956'
const CURRENT_ID = 'bd3bf483-d64d-4aa3-82d7-8b479f97194c'

function projectPage(searchParams: { tab?: string; estimate?: string | string[] }) {
  return ProjectPage({ params: Promise.resolve({ id: PROJECT_ID }), searchParams: Promise.resolve(searchParams) })
}

async function renderPage(page: Awaited<ReturnType<typeof ProjectPage>>) {
  const stream = await renderToReadableStream(page)
  await stream.allReady
  return new Response(stream).text()
}

describe('estimate notification links', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getProjectById.mockResolvedValue({ id: PROJECT_ID, company_id: COMPANY_ID })
    getEstimateById.mockResolvedValue({ id: HISTORICAL_ID, is_current: false })
    getCurrentEstimate.mockResolvedValue({ id: CURRENT_ID, is_current: true })
  })

  it('redirects the stored nested path to the existing project page with the exact estimate ID', async () => {
    await expect(LegacyEstimatePage({ params: Promise.resolve({ id: PROJECT_ID, estimateId: HISTORICAL_ID }) }))
      .rejects.toThrow(`/projects/${PROJECT_ID}?tab=estimate&estimate=${HISTORICAL_ID}`)
  })

  it('renders the requested historical version and its invoices instead of the current estimate', async () => {
    const html = await renderPage(await projectPage({ tab: 'estimate', estimate: HISTORICAL_ID }))
    expect(html).toContain(`<output data-current="false">${HISTORICAL_ID}</output>`)
    expect(getEstimateById).toHaveBeenCalledExactlyOnceWith(supabase, HISTORICAL_ID, {
      projectId: PROJECT_ID,
      companyId: COMPANY_ID,
    })
    expect(getInvoicesByEstimateId).toHaveBeenCalledExactlyOnceWith(supabase, HISTORICAL_ID)
    expect(getCurrentEstimate).not.toHaveBeenCalled()
  })

  it('opens the current estimate for an ordinary project visit', async () => {
    const html = await renderPage(await projectPage({}))
    expect(html).toContain(`<output data-current="true">${CURRENT_ID}</output>`)
    expect(getEstimateById).not.toHaveBeenCalled()
  })

  it('offers a way back when the linked estimate is missing or belongs to another project', async () => {
    getEstimateById.mockResolvedValue(null)
    const html = await renderPage(await projectPage({ tab: 'estimate', estimate: HISTORICAL_ID }))
    expect(html).toContain('Estimate unavailable')
    expect(html).toContain('href="/notifications"')
    expect(html).toContain(`href="/projects/${PROJECT_ID}"`)
    expect(getCurrentEstimate).not.toHaveBeenCalled()
  })

  it('does not look up any estimate when the project is inaccessible', async () => {
    getProjectById.mockResolvedValue(null)
    const html = await renderPage(await projectPage({ tab: 'estimate', estimate: HISTORICAL_ID }))
    expect(html).toContain('href="/notifications"')
    expect(html).not.toContain(`href="/projects/${PROJECT_ID}"`)
    expect(getEstimateById).not.toHaveBeenCalled()
  })
})
