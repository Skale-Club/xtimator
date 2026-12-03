'use client'

import { useLinkStatus } from 'next/link'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

function ScreenNavigationPending({ label }: { label: string }) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    // Cached/quick navigations need no flash of a loading indicator.
    const timer = window.setTimeout(() => setVisible(true), 150)
    return () => window.clearTimeout(timer)
  }, [])
  if (!visible || typeof document === 'undefined') return null
  // A portal keeps the viewport position independent of the fixed nav and its
  // overflow/transform ancestors. It never blocks another navigation or modal.
  return createPortal(
    <div
      data-navigation-loader
      className="pointer-events-none fixed inset-x-0 z-40 grid place-items-center"
      style={{ top: 'var(--app-vv-top, 0px)', height: 'var(--app-vvh, 100dvh)' }}
    >
      <div role="status" aria-live="polite" aria-label={label} data-navigation-pending
        className="flex flex-col items-center gap-3 rounded-2xl border border-border/70 bg-card/95 px-6 py-5 text-card-foreground shadow-lg backdrop-blur-sm">
        <Loader2 className="size-8 text-primary motion-safe:animate-spin" aria-hidden />
        <span className="text-sm font-medium">{label}</span>
      </div>
    </div>,
    document.body,
  )
}

/** Must be a child of Link so Next owns its pending/completed/cancelled state. */
export function NavigationPending({ label, className, placement = 'inline' }: {
  label: string
  className?: string
  placement?: 'inline' | 'screen'
}) {
  const { pending } = useLinkStatus()
  if (!pending) return null
  if (placement === 'screen') return <ScreenNavigationPending label={label} />

  return (
    <span
      role="status"
      aria-label={label}
      data-navigation-pending=""
      className={cn('pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-primary', className)}
    >
      <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden />
    </span>
  )
}
