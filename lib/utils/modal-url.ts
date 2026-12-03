/**
 * Modal URL helpers — toggle the `modal` search param via the native History
 * API instead of router.push/replace.
 *
 * Why: opening a modal is purely client state (a Dialog reads `useSearchParams`
 * to flip `isOpen`). Using `router.push(?modal=…)` forces Next.js to fetch a
 * fresh RSC payload and re-render the current page before the navigation
 * transition commits — and `useSearchParams` only updates on commit, so on a
 * heavy page the modal can't even appear until the server responds.
 *
 * `window.history.pushState`/`replaceState` integrate with the Next.js Router
 * (supported alongside useSearchParams since 14.1), so the param — and thus the
 * dialog — updates instantly with zero server round-trip. The page behind the
 * modal doesn't need to change, so skipping its re-render is exactly right.
 */

import { newProjectHref } from '@/lib/estimate/creation-href'

function mutateUrl(
  mutate: (params: URLSearchParams) => void,
  mode: 'push' | 'replace',
): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  mutate(url.searchParams)
  const search = url.searchParams.toString()
  const next = `${url.pathname}${search ? `?${search}` : ''}${url.hash}`
  if (mode === 'push') window.history.pushState(null, '', next)
  else window.history.replaceState(null, '', next)
}

/** Open a modal by setting `?modal=<value>` (preserves other params). */
export function openModalParam(value: string): void {
  mutateUrl((params) => params.set('modal', value), 'push')
}

/** Open a fresh capture from the global shortcut or the Projects toolbar. */
export function openNewProjectModal(): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  window.history.pushState(null, '', `${url.pathname}${newProjectHref(url.search)}${url.hash}`)
}

/**
 * Close the current modal by removing `modal` (plus any extra params the modal
 * owns, e.g. `editProjectId`). Uses replaceState so closing doesn't leave an
 * extra history entry.
 */
export function closeModalParam(...extraKeys: string[]): void {
  mutateUrl((params) => {
    params.delete('modal')
    for (const key of extraKeys) params.delete(key)
  }, 'replace')
}

/**
 * Read a one-shot search param and remove it from the URL (replaceState, no
 * history entry, no re-render of the page behind). Returns null when absent.
 * Used for values that seed a modal once (e.g. the "Answer with AI" text) and
 * must not stick to the URL or re-apply on a refresh.
 */
export function consumeSearchParam(key: string): string | null {
  if (typeof window === 'undefined') return null
  const value = new URL(window.location.href).searchParams.get(key)
  if (value === null) return null
  mutateUrl((params) => params.delete(key), 'replace')
  return value
}
