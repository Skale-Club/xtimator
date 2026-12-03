import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Link from 'next/link'
import { NavigationPending } from '@/components/app-shell/navigation-pending'

const route = vi.hoisted(() => ({ pathname: '/price-book', pendingHref: null as string | null }))
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }))
vi.mock('next/link', async () => {
  const { createContext, useContext } = await import('react')
  const status = createContext({ pending: false })
  return {
    default: ({ href, children, prefetch, ...props }: React.ComponentProps<'a'> & { href: string; prefetch?: boolean }) => (
      <status.Provider value={{ pending: route.pendingHref === href }}>
        <a href={href} data-prefetch={prefetch} {...props}>{children}</a>
      </status.Provider>
    ),
    useLinkStatus: () => useContext(status),
  }
})

import { BottomNav } from '@/components/app-shell/bottom-nav'

beforeEach(() => { vi.useFakeTimers(); window.history.replaceState(null, '', '/') })
afterEach(() => { cleanup(); vi.useRealTimers(); route.pathname = '/price-book'; route.pendingHref = null })

describe('navigation feedback', () => {
  it('renders mobile navigation in the initial server HTML', () => {
    const html = renderToString(<BottomNav />)
    expect(html).toContain('href="/clients"')
    expect(html).toContain('href="/projects"')
  })

  it('shows delayed loading outside the fixed bar and clears it when navigation finishes', async () => {
    route.pendingHref = '/clients'
    const { rerender } = render(<BottomNav />)
    const clients = screen.getByRole('link', { name: 'Clients' })
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    const loader = screen.getByRole('status', { name: 'Loading...' })
    expect(loader.closest('[data-navigation-loader]')?.parentElement).toBe(document.body)
    expect(within(screen.getByTestId('bottom-nav')).queryByRole('status')).toBeNull()
    expect(within(clients).queryByRole('status')).toBeNull()
    expect(within(screen.getByRole('link', { name: 'Projects' })).queryByRole('status')).toBeNull()
    expect(screen.getByRole('link', { name: 'Prices · Price Book' }).getAttribute('aria-current')).toBe('page')

    route.pendingHref = null
    route.pathname = '/clients'
    rerender(<BottomNav />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(clients.getAttribute('aria-current')).toBe('page')
  })

  it('clears loading after a cancelled navigation without changing the current page', async () => {
    route.pendingHref = '/clients'
    const { rerender } = render(<BottomNav />)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(screen.getByRole('status')).toBeTruthy()

    route.pendingHref = null
    rerender(<BottomNav />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('link', { name: 'Prices · Price Book' }).getAttribute('aria-current')).toBe('page')
  })

  it('does not flash a loader for a quick navigation or a cancelled delay', async () => {
    route.pendingHref = '/clients'
    const { rerender } = render(<BottomNav />)
    route.pendingHref = null
    rerender(<BottomNav />)
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([false, true])('removes pending timers and the portal on unmount (visible: %s)', async visible => {
    route.pendingHref = '/clients'
    const { unmount } = render(<BottomNav />)
    if (visible) {
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(screen.getByRole('status')).toBeTruthy()
    }
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('keeps the sidebar-compatible default inline', () => {
    route.pendingHref = '/clients'
    render(<Link href="/clients">Clients<NavigationPending label="Loading..." /></Link>)
    expect(within(screen.getByRole('link', { name: /Clients/ })).getByRole('status')).toBeTruthy()
    expect(document.querySelector('[data-navigation-loader]')).toBeNull()
  })

  it('opens the new-estimate modal without a route loader', async () => {
    render(<BottomNav />)
    fireEvent.click(screen.getByRole('button', { name: 'New Xtimate' }))
    expect(new URLSearchParams(window.location.search).get('modal')).toBe('new-project')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('bottom bar labels and primary button', () => {
  it('shows short labels on the bar and includes the visible Prices label in the link name', () => {
    render(<BottomNav />)
    const prices = screen.getByRole('link', { name: 'Prices · Price Book' })
    expect(prices.textContent).toContain('Prices')
    expect(prices.textContent).not.toContain('Price Book')
    const create = screen.getByRole('button', { name: 'New Xtimate' })
    expect(create.textContent).toContain('New')
    expect(create.textContent).not.toContain('Xtimate')
  })

  it('draws the primary button as a plain plus with no outline ring', () => {
    render(<BottomNav />)
    const create = screen.getByRole('button', { name: 'New Xtimate' })
    expect(create.querySelector('svg.lucide-plus')).toBeTruthy()
    expect(create.querySelector('svg.lucide-folder-plus')).toBeNull()
    expect(create.innerHTML).not.toContain('ring-background')
  })
})
