import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { UpdateAvailableBanner, UPDATE_CHECK_INTERVAL_MS } from '@/components/pwa/update-available-banner'
import { useHoldUpdateReload } from '@/lib/deploy/stale-build'

const health = (commit: string, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify({ ok: status === 200, commit }), { status })) as unknown as typeof fetch

/** Brings the app back to the foreground (the TWA case) and lets the check finish. */
async function comeBack() {
  await act(async () => {
    vi.advanceTimersByTime(60_000)
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

function Holder({ held }: { held: boolean }) {
  useHoldUpdateReload(held)
  return null
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  window.sessionStorage.clear()
  vi.stubEnv('NEXT_DEPLOYMENT_ID', 'build-old')
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('UpdateAvailableBanner', () => {
  it('shows nothing until a check finds a newer build', async () => {
    const fetchImpl = health('build-new')
    render(<UpdateAvailableBanner fetchImpl={fetchImpl} />)
    expect(screen.queryByTestId('update-available-banner')).toBeNull()
    await comeBack()
    expect(fetchImpl).toHaveBeenCalledWith('/api/health?quick=1', { cache: 'no-store' })
    expect(screen.getByText('A new version of Xtimator is available')).toBeTruthy()
  })

  it('stays hidden for the same build, a failed check or an unknown commit', async () => {
    for (const fetchImpl of [health('build-old'), health('build-new', 503), health('unknown')]) {
      const { unmount } = render(<UpdateAvailableBanner fetchImpl={fetchImpl} />)
      await comeBack()
      expect(screen.queryByTestId('update-available-banner')).toBeNull()
      unmount()
    }
  })

  it('checks every interval while visible, never while hidden', async () => {
    const fetchImpl = health('build-old')
    render(<UpdateAvailableBanner fetchImpl={fetchImpl} />)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => {
      vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS)
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS)
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('reloads on Update', async () => {
    const reload = vi.fn()
    render(<UpdateAvailableBanner fetchImpl={health('build-new')} reload={reload} />)
    await comeBack()
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not come back for a dismissed build, only for the next one', async () => {
    const { unmount } = render(<UpdateAvailableBanner fetchImpl={health('build-new')} />)
    await comeBack()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByTestId('update-available-banner')).toBeNull()
    await comeBack()
    expect(screen.queryByTestId('update-available-banner')).toBeNull()
    unmount()

    render(<UpdateAvailableBanner fetchImpl={health('build-newer')} />)
    await comeBack()
    expect(screen.getByTestId('update-available-banner')).toBeTruthy()
  })

  it('hides while a screen holds unsaved work, and returns when it is released', async () => {
    const { rerender } = render(
      <>
        <Holder held />
        <UpdateAvailableBanner fetchImpl={health('build-new')} />
      </>,
    )
    await comeBack()
    expect(screen.queryByTestId('update-available-banner')).toBeNull()
    rerender(
      <>
        <Holder held={false} />
        <UpdateAvailableBanner fetchImpl={health('build-new')} />
      </>,
    )
    expect(screen.getByTestId('update-available-banner')).toBeTruthy()
  })

  it('releases the hold when the holding screen unmounts', async () => {
    const fetchImpl = health('build-new')
    const tree = (mounted: boolean) => (
      <>
        {mounted && <Holder held />}
        <UpdateAvailableBanner fetchImpl={fetchImpl} />
      </>
    )
    const { rerender } = render(tree(true))
    await comeBack()
    expect(screen.queryByTestId('update-available-banner')).toBeNull()
    rerender(tree(false))
    expect(screen.getByTestId('update-available-banner')).toBeTruthy()
  })
})
