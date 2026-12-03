'use client'

import { T } from '@/components/i18n/t'
import * as Sentry from '@sentry/nextjs'
import { useEffect } from 'react'
import { isRecoverableChunkError, recoverFromStaleChunkError } from '@/lib/pwa/chunk-recovery'

export interface PublicLinkErrorProps {
  error: Error & { digest?: string }
  reset: () => void
}

export function PublicLinkError({
  error,
  reset,
  kind,
}: PublicLinkErrorProps & { kind: 'estimate' | 'change-order' }) {
  useEffect(() => {
    Sentry.captureException(error)
    recoverFromStaleChunkError(error).catch(() => {})
  }, [error])

  const isChunkError = isRecoverableChunkError(error)

  return (
    <div data-theme="light" className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-8 text-center text-foreground">
      <p className="text-lg font-medium">
        <T text={kind === 'estimate' ? "We couldn't load this estimate." : "We couldn't load this change order."} />
      </p>
      <p className="max-w-sm text-sm text-muted-foreground">
        <T>Something went wrong on our end. Please try again, or contact the business that sent you this link.</T>
      </p>
      {error.digest && (
        <p className="font-mono text-xs text-muted-foreground/60"><T text={"Error ID:"} /> {error.digest}</p>
      )}
      <button
        onClick={() => {
          if (isChunkError) {
            recoverFromStaleChunkError(error).catch(() => reset())
            return
          }
          reset()
        }}
        className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary/90"
      >
        <T text={"Try again"} />
      </button>
    </div>
  )
}
