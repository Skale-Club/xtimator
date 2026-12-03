import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/projects', useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next/link', () => ({ default: ({ href, children, prefetch, ...props }: { href: string; children: ReactNode; prefetch?: boolean }) => { void prefetch; return <a href={href} {...props}>{children}</a> }, useLinkStatus: () => ({ pending: false }) }))
vi.mock('@/components/projects/project-table', () => ({ ProjectTable: ({ headerRight }: { headerRight: ReactNode }) => <section>{headerRight}</section> }))
vi.mock('@/components/projects/client-filter', () => ({ ClientFilter: () => null }))
vi.mock('@/components/tour/tour-provider', () => ({ useTourContext: () => ({ setShowWelcome: vi.fn(), setIsReviewMode: vi.fn() }) }))
vi.mock('@/components/tour/use-tour', () => ({ useTour: () => ({ resetAllTourState: vi.fn(), startTour: vi.fn() }) }))
vi.mock('@/components/tour/contextual-tooltip', () => ({ ContextualTooltip: ({ children }: { children: ReactNode }) => children, TOOLTIP_KEYS: { clients: 'clients', priceBook: 'prices' } }))
vi.mock('@/components/app-shell/company-selector', () => ({ CompanySelector: () => null }))
vi.mock('@/components/pwa/install-app-menu-item', () => ({ InstallAppMenuItem: () => null, InstallAppDialog: () => null }))

import { ProjectsPageShell } from '@/components/projects/projects-page-shell'
import { Sidebar } from '@/components/app-shell/sidebar'
import { BottomNav } from '@/components/app-shell/bottom-nav'
import { TooltipProvider } from '@/components/ui/tooltip'
import { editEstimateHref, newProjectHref } from '@/lib/estimate/creation-href'

beforeEach(() => {
  window.history.replaceState(null, '', '/projects')
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('project creation entry points', () => {
  it.each([
    { status: 'active' as const, clientId: null, projects: [] },
    { status: 'active' as const, clientId: 'client-one', projects: [] },
    { status: 'archived' as const, clientId: null, projects: [] },
    { status: 'active' as const, clientId: null, projects: [{ id: 'project-one' }] },
  ])('keeps one Projects toolbar action in $status with client $clientId', (state) => {
    render(<ProjectsPageShell {...state} projects={state.projects as never} currencyCode="USD" companyId="company-one" clients={[]} />)
    expect(screen.getAllByRole('button', { name: 'New Project' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'New Project' }))
    expect(window.location.pathname).toBe('/projects')
    expect(new URLSearchParams(window.location.search).get('modal')).toBe('new-project')
  })

  it.each(['projects', 'global'])('starts fresh from %s without inheriting stale client/AI edit state', (entry) => {
    window.history.replaceState(null, '', '/projects?status=archived&client=filter-client&q=kitchen&clientId=old-client&editProjectId=old-project&fresh=1&refinePrefill=old#section')
    if (entry === 'global') render(<BottomNav />)
    else render(<ProjectsPageShell status="active" clientId={null} currencyCode="USD" companyId="company-one" clients={[]} projects={[]} />)
    fireEvent.click(screen.getByRole('button', { name: entry === 'global' ? 'New Xtimate' : 'New Project' }))
    const params = new URLSearchParams(window.location.search)
    expect(params.get('modal')).toBe('new-project')
    expect(params.get('status')).toBe('archived'); expect(params.get('q')).toBe('kitchen')
    expect(params.get('client')).toBe('filter-client'); expect(window.location.hash).toBe('#section')
    for (const key of ['clientId', 'editProjectId', 'fresh', 'refinePrefill']) expect(params.has(key)).toBe(false)
  })

  it('retains explicit existing-project AI edit URLs', () => {
    const params = new URLSearchParams(editEstimateHref('?q=kitchen', 'existing-project', 'Change the paint'))
    expect(params.get('editProjectId')).toBe('existing-project')
    expect(params.get('refinePrefill')).toBe('Change the paint')
    expect(new URLSearchParams(newProjectHref('?clientId=old')).has('clientId')).toBe(false)
  })

  it('routes desktop navigation to Projects without a third direct-create shortcut', () => {
    render(<TooltipProvider><Sidebar branding={{ appName: 'Xtimator', logoUrl: null }} company={{ id: 'company-one', name: 'Example', logo_url: null, owner_name: null }} memberships={[]} /></TooltipProvider>)
    expect(screen.getByRole('link', { name: 'Projects' }).getAttribute('href')).toBe('/projects')
    expect(screen.queryByRole('button', { name: 'New Xtimate' })).toBeNull()
    expect(document.querySelector('[data-tour="new-project"]')).toBeNull()
    expect(document.querySelector('[data-tour="projects"]')).toBeTruthy()
  })
})
