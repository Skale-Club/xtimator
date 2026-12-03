'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { useTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import {
  isUpdateReloadHeld,
  newerLiveBuildId,
  subscribeUpdateReloadHold,
} from '@/lib/deploy/stale-build'

/**
 * "A new version is available": the app (web, PWA and the Android TWA, which
 * all load xtimator.com) can stay open for days, so a page opened before a
 * deploy keeps running the old build until it navigates. This notice offers
 * the reload. It checks when the app comes back to the foreground and every
 * few minutes while visible, and stays hidden while a screen holds work a
 * reload would lose (useHoldUpdateReload).
 */

export const UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000
/** Focus and visibility events fire together; one check covers both. */
const MIN_CHECK_GAP_MS = 30 * 1000
const DISMISS_KEY = 'xtimator:update-dismissed'

function dismissedBuild(): string | null {
  try {
    return window.sessionStorage.getItem(DISMISS_KEY)
  } catch {
    return null
  }
}

export function UpdateAvailableBanner({
  fetchImpl,
  reload,
}: {
  fetchImpl?: typeof fetch
  reload?: () => void
} = {}) {
  const { t } = useTranslation()
  const [liveBuild, setLiveBuild] = useState<string | null>(null)
  const [held, setHeld] = useState(false)
  const lastCheck = useRef(0)
  const checking = useRef(false)

  const check = useCallback(async () => {
    if (document.visibilityState !== 'visible' || checking.current) return
    const now = Date.now()
    if (now - lastCheck.current < MIN_CHECK_GAP_MS) return
    lastCheck.current = now
    checking.current = true
    try {
      const live = await newerLiveBuildId(fetchImpl ?? fetch, { quick: true })
      if (live && live !== dismissedBuild()) setLiveBuild(live)
    } finally {
      checking.current = false
    }
  }, [fetchImpl])

  useEffect(() => {
    // The page was just loaded, so it is current: the first check waits.
    lastCheck.current = Date.now()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    const id = window.setInterval(onVisible, UPDATE_CHECK_INTERVAL_MS)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.clearInterval(id)
    }
  }, [check])

  useEffect(() => {
    setHeld(isUpdateReloadHeld())
    return subscribeUpdateReloadHold(() => setHeld(isUpdateReloadHeld()))
  }, [])

  if (!liveBuild || held) return null

  function handleDismiss() {
    try {
      if (liveBuild) window.sessionStorage.setItem(DISMISS_KEY, liveBuild)
    } catch {
      // Storage blocked: the notice just comes back on the next check.
    }
    setLiveBuild(null)
  }

  return (
    <div
      role="status"
      data-testid="update-available-banner"
      className="fixed bottom-[calc(env(safe-area-inset-bottom,_0px)_+_5rem)] left-4 right-4 z-[51] flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-xl sm:left-auto sm:right-4 sm:max-w-sm lg:bottom-6 lg:left-1/2 lg:right-auto lg:-translate-x-1/2"
    >
      <RefreshCw className="h-5 w-5 shrink-0 text-primary" aria-hidden />
      <p className="flex-1 text-sm text-foreground">
        <T text={'A new version of Xtimator is available'} />
      </p>
      <button
        type="button"
        onClick={() => (reload ?? (() => window.location.reload()))()}
        className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
      >
        <T text={'Update'} />
      </button>
      <button
        type="button"
        onClick={handleDismiss}
        className="rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
        aria-label={t('Dismiss')}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
