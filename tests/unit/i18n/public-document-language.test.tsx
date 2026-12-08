import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CanonicalEstimateError from '@/app/estimate/[token]/(canonical)/error'
import CanonicalEstimateLayout from '@/app/estimate/[token]/(canonical)/layout'
import CanonicalEstimatePage, { generateMetadata as canonicalMetadata } from '@/app/estimate/[token]/(canonical)/page'
import FriendlyEstimateError from '@/app/estimate/[token]/[estimateSlug]/error'
import FriendlyEstimateLayout from '@/app/estimate/[token]/[estimateSlug]/layout'
import FriendlyEstimatePage, { generateMetadata as friendlyMetadata } from '@/app/estimate/[token]/[estimateSlug]/page'
import ChangeOrderError from '@/app/change-order/[token]/error'
import ChangeOrderLayout from '@/app/change-order/[token]/layout'
import { generateMetadata as changeOrderMetadata } from '@/app/change-order/[token]/page'
import { LanguageProvider } from '@/lib/i18n/language-context'
import { PUBLIC_SLUG_TOKEN_LENGTH } from '@/lib/estimate/public-url'

const mocks = vi.hoisted(() => ({
  canonicalLock: vi.fn(),
  friendlyLock: vi.fn(),
  canonicalData: vi.fn(),
  friendlyData: vi.fn(),
  changeOrderData: vi.fn(),
  hasValidUnlock: vi.fn(),
  cookies: vi.fn(),
  ownerVisit: vi.fn(),
  estimateView: vi.fn(),
  changeOrderView: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock('next/headers', () => ({ cookies: mocks.cookies, headers: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => { throw new Error('Not found') },
}))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/pwa/chunk-recovery', () => ({
  isRecoverableChunkError: () => false,
  recoverFromStaleChunkError: async () => {},
}))
vi.mock('@/lib/queries/share', () => ({
  getShareLockCheck: mocks.canonicalLock,
  getShareLockCheckByPublicToken: mocks.friendlyLock,
  getEstimateByShareToken: mocks.canonicalData,
  getEstimateByPublicToken: mocks.friendlyData,
  getShareLinkState: vi.fn(),
  getShareLinkStateByPublicToken: vi.fn(),
}))
vi.mock('@/lib/auth/share-password', () => ({
  ESTIMATE_UNLOCK_COOKIE: 'estimate-unlock',
  hasValidUnlock: mocks.hasValidUnlock,
}))
vi.mock('@/app/estimate/[token]/actions', () => ({ logEstimateView: mocks.estimateView, unlockEstimate: vi.fn() }))
vi.mock('@/app/estimate/[token]/contract-links', () => ({ loadPublicContract: vi.fn() }))
vi.mock('@/lib/change-orders/queries', () => ({
  getChangeOrderByShareToken: mocks.changeOrderData,
  recordChangeOrderView: mocks.changeOrderView,
}))
vi.mock('@/components/share/estimate-view', () => ({ EstimateView: () => null }))
vi.mock('@/components/share/change-order-view', () => ({ ChangeOrderView: () => null }))
vi.mock('@/lib/estimates/owner-visit', () => ({ isOwnerVisit: mocks.ownerVisit }))
vi.mock('@/lib/platform-config', () => ({ getBranding: vi.fn() }))

const canonicalToken = '11111111-1111-4111-8111-111111111111'
const shortToken = 'A'.repeat(PUBLIC_SLUG_TOKEN_LENGTH)
const canonicalProps = { params: Promise.resolve({ token: canonicalToken }) }

// Link previews read openGraph, so every estimate metadata branch sets its own
// instead of inheriting the platform home page's from the root layout.
const plainMetadata = (title: string) => ({
  title: { absolute: title },
  openGraph: { title, type: 'website' },
  twitter: { card: 'summary_large_image', title },
})
const openMetadata = (title: string, description: string, previewTitle: string, siteName: string) => ({
  title: { absolute: title },
  description,
  openGraph: { title: previewTitle, description: title, type: 'website', siteName },
  twitter: { card: 'summary_large_image', title: previewTitle, description: title },
})
const friendlyProps = {
  // A UUID-shaped company slug still resolves through the short token.
  params: Promise.resolve({ token: canonicalToken, estimateSlug: `kitchen-${shortToken}` }),
}

function protectedEstimate(language: 'pt' | 'es') {
  return {
    status: 'ok',
    language,
    shareToken: canonicalToken,
    passwordHash: 'hash',
    branding: { companyName: 'Business', logoUrl: null, brandColor: null },
  }
}

function renderUnderEnglishApp(content: ReactNode) {
  return render(<LanguageProvider initialLanguage="en">{content}</LanguageProvider>)
}

describe('public document language', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.cookies.mockResolvedValue({ get: () => undefined })
    mocks.hasValidUnlock.mockReturnValue(false)
    vi.stubGlobal('fetch', mocks.fetch)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('uses the document language for the canonical protected page and metadata before reading content', async () => {
    mocks.canonicalLock.mockResolvedValue(protectedEstimate('pt'))

    const page = await CanonicalEstimatePage(canonicalProps)
    const layout = await CanonicalEstimateLayout({ ...canonicalProps, children: page })
    renderUnderEnglishApp(layout)

    expect(screen.getByRole('heading').textContent).toBe('Este orçamento é protegido por senha')
    expect(await canonicalMetadata(canonicalProps)).toEqual(plainMetadata('Orçamento protegido'))
    expect(mocks.canonicalData).not.toHaveBeenCalled()
    expect(mocks.ownerVisit).not.toHaveBeenCalled()
    expect(mocks.estimateView).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('binds the friendly protected link to the real token and queries only the short token', async () => {
    mocks.friendlyLock.mockResolvedValue(protectedEstimate('es'))

    const page = await FriendlyEstimatePage(friendlyProps)
    const layout = await FriendlyEstimateLayout({ ...friendlyProps, children: page })
    renderUnderEnglishApp(layout)

    expect(screen.getByRole('heading').textContent).toBe('Este presupuesto está protegido con contraseña')
    expect(await friendlyMetadata(friendlyProps)).toEqual(plainMetadata('Presupuesto protegido'))
    expect(mocks.friendlyLock).toHaveBeenCalledWith(shortToken)
    expect(mocks.hasValidUnlock).toHaveBeenCalledWith(undefined, canonicalToken)
    expect(mocks.canonicalLock).not.toHaveBeenCalled()
    expect(mocks.friendlyData).not.toHaveBeenCalled()
  })

  it('localizes the expired friendly link and metadata without cookies or a content query', async () => {
    mocks.friendlyLock.mockResolvedValue({ status: 'expired', language: 'es' })

    renderUnderEnglishApp(await FriendlyEstimatePage(friendlyProps))
    expect(screen.getByRole('heading').textContent).toBe('Este enlace del presupuesto ha caducado')
    expect(await friendlyMetadata(friendlyProps)).toEqual(plainMetadata('Este enlace del presupuesto ha caducado'))
    expect(mocks.cookies).not.toHaveBeenCalled()
    expect(mocks.friendlyData).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('keeps Portuguese expiration metadata separate from password checks and estimate content', async () => {
    mocks.canonicalLock.mockResolvedValue({ status: 'expired', language: 'pt' })

    expect(await canonicalMetadata(canonicalProps)).toEqual(plainMetadata('Este link do orçamento expirou'))
    renderUnderEnglishApp(await CanonicalEstimatePage(canonicalProps))
    expect(screen.getByRole('heading').textContent).toBe('Este link do orçamento expirou')
    expect(mocks.cookies).not.toHaveBeenCalled()
    expect(mocks.canonicalData).not.toHaveBeenCalled()
  })

  it('uses the signed document language and keeps company and project names intact in open metadata', async () => {
    mocks.canonicalLock.mockResolvedValue({ ...protectedEstimate('pt'), passwordHash: null })
    mocks.canonicalData.mockResolvedValue({
      estimate: { language: 'es', company: { name: 'Business {name}' }, project: { name: 'Projeto São Paulo' } },
    })

    expect(await canonicalMetadata(canonicalProps)).toEqual(openMetadata(
      'Presupuesto de Business {name}',
      'Consulta el presupuesto para Projeto São Paulo',
      'Projeto São Paulo',
      'Business {name}',
    ))
    expect(mocks.cookies).not.toHaveBeenCalled()
    expect(mocks.ownerVisit).not.toHaveBeenCalled()
    expect(mocks.estimateView).not.toHaveBeenCalled()
  })

  it('reads friendly content for metadata only after a valid unlock for the real token', async () => {
    mocks.friendlyLock.mockResolvedValue(protectedEstimate('pt'))
    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'unlock-cookie' }) })
    mocks.hasValidUnlock.mockReturnValue(true)
    mocks.friendlyData.mockResolvedValue({
      estimate: { language: 'pt', company: { name: 'Business' }, project: { name: 'My project' } },
    })

    expect(await friendlyMetadata(friendlyProps)).toEqual(openMetadata(
      'Orçamento de Business',
      'Veja o orçamento para My project',
      'My project',
      'Business',
    ))
    expect(mocks.hasValidUnlock).toHaveBeenCalledWith('unlock-cookie', canonicalToken)
    expect(mocks.hasValidUnlock.mock.invocationCallOrder[0]).toBeLessThan(mocks.friendlyData.mock.invocationCallOrder[0])
  })

  it('uses English metadata for malformed links when the document language is unknown', async () => {
    expect(await canonicalMetadata({ params: Promise.resolve({ token: 'company-slug' }) })).toEqual(
      plainMetadata('Estimate Not Found'),
    )
    expect(await friendlyMetadata({ params: Promise.resolve({ token: 'company-slug', estimateSlug: 'bad' }) })).toEqual({
      title: { absolute: 'Estimate Not Found' },
    })
    expect(mocks.canonicalLock).not.toHaveBeenCalled()
    expect(mocks.friendlyLock).not.toHaveBeenCalled()
    expect(mocks.cookies).not.toHaveBeenCalled()
  })

  it('renders canonical and friendly error boundaries in the language provided by their layouts', async () => {
    mocks.canonicalLock.mockResolvedValue(protectedEstimate('pt'))
    mocks.friendlyLock.mockResolvedValue(protectedEstimate('es'))
    const props = { error: new Error('Service unavailable'), reset: vi.fn() }

    const canonical = await CanonicalEstimateLayout({ ...canonicalProps, children: <CanonicalEstimateError {...props} /> })
    const friendly = await FriendlyEstimateLayout({ ...friendlyProps, children: <FriendlyEstimateError {...props} /> })
    renderUnderEnglishApp(<>{canonical}{friendly}</>)

    expect(screen.getByText('Não foi possível carregar este orçamento.').closest('[lang]')?.getAttribute('lang')).toBe('pt-BR')
    expect(screen.getByText('No pudimos cargar este presupuesto.').closest('[lang]')?.getAttribute('lang')).toBe('es')
    expect(mocks.canonicalData).not.toHaveBeenCalled()
    expect(mocks.friendlyData).not.toHaveBeenCalled()
    expect(mocks.cookies).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('lets the public boundary use the app language if the minimal lock read fails', async () => {
    const error = new Error('Service unavailable')
    mocks.canonicalLock.mockRejectedValue(error)

    const layout = await CanonicalEstimateLayout({
      ...canonicalProps,
      children: <CanonicalEstimateError error={error} reset={vi.fn()} />,
    })
    render(<LanguageProvider initialLanguage="es">{layout}</LanguageProvider>)

    expect(screen.getByText('No pudimos cargar este presupuesto.')).toBeTruthy()
    expect(mocks.canonicalData).not.toHaveBeenCalled()
    expect(mocks.cookies).not.toHaveBeenCalled()
  })

  it('localizes change-order metadata and errors with the authorized document read', async () => {
    mocks.changeOrderData.mockResolvedValue({
      changeOrder: { number: 7 }, company: { name: 'Business' }, estimate: { language: 'es', projectName: 'Project' },
    })
    const error = <ChangeOrderError error={new Error('Service unavailable')} reset={vi.fn()} />

    renderUnderEnglishApp(await ChangeOrderLayout({ ...canonicalProps, children: error }))

    expect(screen.getByText('No pudimos cargar esta orden de cambio.')).toBeTruthy()
    expect(await changeOrderMetadata(canonicalProps)).toEqual({
      title: { absolute: 'Orden de cambio n.º 7 de Business' },
      description: 'Revisa una orden de cambio para Project',
    })
    expect(mocks.changeOrderData).toHaveBeenCalledWith(canonicalToken)
    expect(mocks.changeOrderView).not.toHaveBeenCalled()
    expect(mocks.ownerVisit).not.toHaveBeenCalled()
    expect(mocks.cookies).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})
