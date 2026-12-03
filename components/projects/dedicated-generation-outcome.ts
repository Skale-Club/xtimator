'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import { skippedPhotosLine } from '@/lib/estimate/photos/skipped-photos-line'
import type { UiTranslate } from '@/lib/i18n/translator'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useClientReady } from '@/hooks/use-client-ready'
import { showBillingBlockToast } from '@/lib/billing/block-toast'
import { pollEstimateOutcome } from '@/lib/estimate/poll-outcome'

type Generation = {
  attemptId: string
  requestId: string
  sourceFingerprint: string
  stage: 'preparing' | 'ready' | 'submitted' | 'terminal'
}

type Options = {
  companyId: string
  projectId: string
  inputType: 'manual_text' | 'photo'
  router: { push: (href: string) => void }
  t: UiTranslate
  vagueMessage: ReactNode
  timeoutMessage: ReactNode
}

type SaveInput = (generation: Generation) => Promise<{ data?: unknown; error?: string; code?: unknown }>

const changed = 'xtimator:dedicated-generation'
const storageFallback = new Map<string, string | null>()
const serverSnapshot = () => null

function subscribe(listener: () => void) {
  window.addEventListener(changed, listener)
  return () => window.removeEventListener(changed, listener)
}

function readStorage(key: string) {
  if (storageFallback.has(key)) return storageFallback.get(key) ?? null
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, generation: Generation | null) {
  const serialized = generation ? JSON.stringify(generation) : null
  try {
    if (serialized) sessionStorage.setItem(key, serialized)
    else sessionStorage.removeItem(key)
    storageFallback.delete(key)
  } catch {
    storageFallback.set(key, serialized)
  }
  window.dispatchEvent(new Event(changed))
}

function parseGeneration(serialized: string | null): Generation | null {
  if (!serialized) return null
  try {
    const state: Partial<Generation> | null = JSON.parse(serialized)
    if (state && typeof state.attemptId === 'string' && typeof state.requestId === 'string' &&
        typeof state.sourceFingerprint === 'string' &&
        (state.stage === 'preparing' || state.stage === 'ready' || state.stage === 'submitted' || state.stage === 'terminal')) {
      return { attemptId: state.attemptId, requestId: state.requestId, sourceFingerprint: state.sourceFingerprint, stage: state.stage }
    }
  } catch {
    // Ignore damaged session data.
  }
  return null
}

async function fingerprint(source: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Follow only this request, including when the HTTP response was lost. */
export function useDedicatedGeneration({ companyId, projectId, inputType, router, t, vagueMessage, timeoutMessage }: Options) {
  const key = `xtimator:dedicated-generation:${JSON.stringify([companyId, projectId, inputType])}`
  const snapshot = useCallback(() => readStorage(key), [key])
  const generation = parseGeneration(useSyncExternalStore(subscribe, snapshot, serverSnapshot))
  const ready = useClientReady()
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const active = useRef<{ key: string; controller: AbortController } | null>(null)
  useEffect(() => () => {
    if (active.current?.key === key) active.current.controller.abort()
  }, [key])

  const run = async (source: string, saveInput?: SaveInput) => {
    if (active.current?.key === key) return
    const current = parseGeneration(readStorage(key))
    if (!source && current?.stage !== 'submitted' && current?.stage !== 'ready') return

    const controller = new AbortController()
    const { signal } = controller
    active.current = { key, controller }
    setActiveKey(key)
    let submitted = current
    let redirecting = false
    try {
      if (submitted?.stage !== 'submitted') {
        if (source) {
          const sourceFingerprint = await fingerprint(source)
          if (signal.aborted) return
          if (current?.sourceFingerprint !== sourceFingerprint || current.stage === 'terminal') {
            const sameSource = current?.sourceFingerprint === sourceFingerprint
            submitted = {
              attemptId: sameSource ? current.attemptId : crypto.randomUUID(),
              requestId: crypto.randomUUID(),
              sourceFingerprint,
              stage: sameSource || inputType === 'photo' ? 'ready' : 'preparing',
            }
            writeStorage(key, submitted)
          }
        }

        if (!submitted) return
        if (submitted.stage === 'preparing') {
          if (!saveInput) return
          const saved = await saveInput(submitted)
          if (signal.aborted) return
          if (saved.error || !saved.data) {
            if (!showBillingBlockToast(saved.code, router, t)) {
              toast.error(localizedNotice(t, pickUiError(saved.error, [], 'Failed to save description')))
            }
            return
          }
        }

        // Save the status before fetch. A disconnect or reload can happen
        // after the server accepts the event but before the browser sees 202.
        submitted = { ...submitted, stage: 'submitted' }
        writeStorage(key, submitted)
        const res = await fetch('/api/generate-estimate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId, attemptId: submitted.attemptId, requestId: submitted.requestId, inputType }),
          signal,
        })
        if (signal.aborted) return
        if (!res.ok) {
          const data = await res.json().catch(() => null) as { error?: string; message?: string; state?: unknown } | null
          if (signal.aborted) return
          // The route's explicit pre-dispatch refusals can be retried. An
          // unrecognized 5xx may have occurred after the send.
          const rejected = [400, 401, 402, 403, 404, 429].includes(res.status) ||
            (res.status === 503 && data?.error === 'service_unavailable')
          if (rejected) {
            writeStorage(key, { ...submitted, stage: 'ready' })
            if (!showBillingBlockToast(data?.state, router, t)) {
              toast.error(localizedNotice(t, pickUiError(data?.message ?? data?.error, [], 'Failed to generate estimate')))
            }
          } else {
            toast.error(timeoutMessage)
          }
          return
        }
      }

      const { attemptId, requestId } = submitted
      const outcome = await pollEstimateOutcome({ projectId, attemptId, requestId, signal, previousEstimateId: null, requireAttemptResult: true })
      if (signal.aborted) return
      switch (outcome.state) {
        case 'completed':
          if (outcome.photosSkipped) {
            toast.info(skippedPhotosLine(t, outcome.photosSkipped), { duration: 15_000 })
          }
          router.push(`/projects/${projectId}?tab=estimate&estimate=${outcome.estimateId}`)
          redirecting = true
          writeStorage(key, null)
          break
        case 'paused':
          showBillingBlockToast('out_of_credits', router, t)
          break
        case 'failed':
          if (!outcome.retrySameRequest) writeStorage(key, { ...submitted, stage: 'terminal' })
          if (outcome.creditBlocked) showBillingBlockToast('out_of_credits', router, t)
          else toast.error(localizedNotice(t, pickUiError(outcome.reason, ['A draft was saved before generation finished. Open the project to review it.'], 'Failed to generate estimate')))
          break
        case 'awaiting_details':
          writeStorage(key, { ...submitted, stage: 'terminal' })
          toast.error(vagueMessage)
          break
        case 'timeout':
          toast.error(timeoutMessage)
          break
      }
    } catch {
      if (!signal.aborted) {
        toast.error(submitted?.stage === 'submitted' ? timeoutMessage : localizedNotice(t, 'Something went wrong. Please try again.'))
      }
    } finally {
      if (active.current?.controller === controller && !redirecting) {
        active.current = null
        if (!signal.aborted) setActiveKey(null)
      }
    }
  }

  return {
    ready,
    isGenerating: activeKey === key,
    checkingStatus: generation?.stage === 'submitted',
    canResume: generation?.stage === 'submitted' || generation?.stage === 'ready',
    run,
  }
}
