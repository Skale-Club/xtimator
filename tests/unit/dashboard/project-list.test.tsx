import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ProjectList } from '@/components/dashboard/project-list'
import type { ProjectWithClient } from '@/lib/queries/dashboard'
import type { EstimateListStatus } from '@/lib/queries/estimate-list-status'

// Mock next/link
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))

// Mock next/navigation (ProjectTable uses useRouter)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

// Mock server actions
vi.mock('@/lib/actions/project', () => ({
  deleteProjectAction: vi.fn(),
}))

// Mock sonner toast
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

function makeProject(overrides: Partial<ProjectWithClient> = {}): ProjectWithClient {
  return {
    id: 'proj-1',
    name: 'Kitchen Remodel',
    project_type: 'construction',
    status: 'draft',
    total: 2500,
    created_at: '2026-04-01T00:00:00Z',
    client: { id: 'client-1', name: 'John Smith' },
    payment_status: null,
    paid_at: null,
    ...overrides,
  }
}

function est(state: 'unopened' | 'viewed' | 'accepted' | 'declined'): EstimateListStatus {
  return {
    estimateId: null, state, views: state === 'unopened' ? 0 : 1, lastViewedAt: null, respondedAt: null,
    hot: false, hotReasons: [], lastActivityAt: null, openedNoAnswer: state === 'viewed', signStarted: false,
  }
}

const sampleProjects: ProjectWithClient[] = [
  makeProject({ id: '1', name: 'Kitchen Remodel', status: 'draft', client: { id: 'c1', name: 'John Smith' }, estimate_status: est('unopened') }),
  makeProject({ id: '2', name: 'Bathroom Tile', status: 'sent', client: { id: 'c2', name: 'Jane Doe' }, estimate_status: est('viewed') }),
  makeProject({ id: '3', name: 'Deck Build', status: 'estimate_ready', client: { id: 'c3', name: 'Bob Jones' }, estimate_status: est('accepted') }),
]

describe('ProjectList', () => {
  it('links to Projects from the empty state without opening project creation', () => {
    render(<ProjectList projects={[]} />)
    expect(screen.getByText('No projects yet')).toBeDefined()
    expect(screen.getByRole('link', { name: 'View projects' }).getAttribute('href')).toBe('/projects')
    expect(screen.queryByRole('link', { name: /new project|create project/i })).toBeNull()
  })

  it('renders project names when projects provided', () => {
    render(<ProjectList projects={sampleProjects} />)
    // Each name appears twice (desktop table + mobile card)
    expect(screen.getAllByText('Kitchen Remodel').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Bathroom Tile').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Deck Build').length).toBeGreaterThanOrEqual(1)
  })

  it('does not offer project duplication in the dashboard action menu', () => {
    render(<ProjectList projects={[sampleProjects[0]]} />)
    const [menu] = screen.getAllByRole('button', { name: 'Actions' })
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false })
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'View' }).getAttribute('href')).toBe('/projects/1')
    expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull()
  })

  it('search filters projects by name', () => {
    render(<ProjectList projects={sampleProjects} />)
    const searchInput = screen.getByPlaceholderText('Search projects...')
    fireEvent.change(searchInput, { target: { value: 'kitchen' } })

    expect(screen.getAllByText('Kitchen Remodel').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryAllByText('Bathroom Tile').length).toBe(0)
    expect(screen.queryAllByText('Deck Build').length).toBe(0)
  })

  it('search filters projects by client name', () => {
    render(<ProjectList projects={sampleProjects} />)
    const searchInput = screen.getByPlaceholderText('Search projects...')
    fireEvent.change(searchInput, { target: { value: 'jane' } })

    expect(screen.getAllByText('Bathroom Tile').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryAllByText('Kitchen Remodel').length).toBe(0)
  })

  it('keeps the bar clean: no status tabs or sort menu outside the Filters panel', () => {
    render(<ProjectList projects={sampleProjects} />)
    expect(screen.queryByRole('radio', { name: 'Accepted' })).toBeNull()
    expect(screen.queryByText('Opened, no answer yet')).toBeNull()
    expect(screen.getByRole('button', { name: /^Filters/ })).toBeDefined()
  })

  it('status filter in the panel shows only matching projects and a removable chip', () => {
    render(<ProjectList projects={sampleProjects} />)
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Accepted' }))

    // Deck Build is accepted
    expect(screen.getAllByText('Deck Build').length).toBeGreaterThanOrEqual(1)
    // Others should be filtered out
    expect(screen.queryAllByText('Kitchen Remodel').length).toBe(0)
    expect(screen.queryAllByText('Bathroom Tile').length).toBe(0)

    fireEvent.click(screen.getByLabelText(/Remove filter.*Accepted/))
    expect(screen.getAllByText('Kitchen Remodel').length).toBeGreaterThanOrEqual(1)
  })

  it('shows no-results empty state when search matches nothing', () => {
    render(<ProjectList projects={sampleProjects} />)
    const searchInput = screen.getByPlaceholderText('Search projects...')
    fireEvent.change(searchInput, { target: { value: 'nonexistent project xyz' } })

    expect(screen.getByText('No projects match your search')).toBeDefined()
    expect(screen.getByText('Clear filters')).toBeDefined()
  })
})
