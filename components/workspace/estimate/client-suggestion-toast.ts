'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import type { AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { toast } from 'sonner'

import { linkProjectToClient, unlinkProjectFromClient } from '@/lib/actions/project'
import type { UiTranslate } from '@/lib/i18n/translator'

export type ClientSuggestion = {
  detectedName: string
  matchedClientId: string | null
  matchedClientName: string | null
  autoLinked: boolean
}

export type GenerateEstimateResponse = {
  estimateId: string
  version: number
  clientSuggestion: ClientSuggestion | null
}

export function getClientSuggestionStorageKey(projectId: string) {
  return `xtimator:client-suggestion:${projectId}`
}

export function storeClientSuggestion(projectId: string, suggestion: ClientSuggestion | null) {
  if (!suggestion || typeof window === 'undefined') return
  window.sessionStorage.setItem(
    getClientSuggestionStorageKey(projectId),
    JSON.stringify(suggestion)
  )
}

export function popStoredClientSuggestion(projectId: string): ClientSuggestion | null {
  if (typeof window === 'undefined') return null

  const key = getClientSuggestionStorageKey(projectId)
  const raw = window.sessionStorage.getItem(key)
  if (!raw) return null

  window.sessionStorage.removeItem(key)
  try {
    const parsed = JSON.parse(raw) as ClientSuggestion
    return parsed?.detectedName ? parsed : null
  } catch {
    return null
  }
}

export function showClientSuggestionToast({
  projectId,
  router,
  suggestion,
  t,
}: {
  projectId: string
  router: AppRouterInstance
  suggestion: ClientSuggestion | null
  t: UiTranslate
}) {
  if (!suggestion) return

  // Auto-link succeeded server-side — show informative toast with Undo
  if (suggestion.autoLinked && suggestion.matchedClientId) {
    toast(localizedNotice(t, 'Client auto-linked: {name}', { name: suggestion.matchedClientName ?? suggestion.detectedName }), {
      description: localizedNotice(t, 'Detected from audio: "{name}"', { name: suggestion.detectedName }),
      action: {
        label: localizedNotice(t, 'Undo'),
        onClick: async () => {
          const result = await unlinkProjectFromClient(projectId)
          if ('error' in result) {
            toast.error(localizedNotice(t, result.error ?? 'Failed to unlink client. Please try again.'))
            return
          }
          toast.success(localizedNotice(t, 'Client unlinked'))
          router.refresh()
        },
      },
    })
    return
  }

  // Match exists but auto-link failed (e.g. server update errored) — fallback to manual Link
  if (suggestion.matchedClientId) {
    toast(localizedNotice(t, 'Detected client: {name}', { name: suggestion.detectedName }), {
      description: localizedNotice(t, 'Match found: {name}', { name: suggestion.matchedClientName ?? suggestion.detectedName }),
      action: {
        label: localizedNotice(t, 'Link'),
        onClick: async () => {
          const result = await linkProjectToClient(projectId, suggestion.matchedClientId!)
          if ('error' in result) {
            toast.error(localizedNotice(t, result.error ?? 'Failed to link client. Please try again.'))
            return
          }
          toast.success(localizedNotice(t, 'Client linked successfully'))
          router.refresh()
        },
      },
    })
    return
  }

  // No match — review existing clients (unchanged)
  toast(localizedNotice(t, 'Detected client: {name}', { name: suggestion.detectedName }), {
    description: localizedNotice(t, 'No existing client matched this name.'),
    action: {
      label: localizedNotice(t, 'Review'),
      onClick: () => router.push('/clients'),
    },
  })
}
