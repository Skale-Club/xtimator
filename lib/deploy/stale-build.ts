'use client'

/**
 * Recovering an autosave editor across a deploy (QA 2026-11-19).
 *
 * Server Action ids change with every build. A page opened before a deploy
 * keeps calling the OLD ids, the new container answers 404, and every
 * autosave fails: an open estimate or change order editor said "Not saved"
 * and everything typed after the deploy was lost on reload. `deploymentId`
 * (next.config.ts) only hard-reloads on NAVIGATION, never for an action
 * fired from a page that is already open.
 *
 * When a save fails and a newer build is live, the editor stashes its draft in
 * sessionStorage (per tab, survives a reload) and reloads. On mount, the editor
 * takes the draft back - only when the server copy is still the one the draft
 * was based on - and the new build saves it.
 */

import { useEffect, useId } from 'react'

const KEY_PREFIX = 'xtimator:stale-draft:'
/** A draft older than this is ignored (it was abandoned, not in flight). */
const MAX_AGE_MS = 60 * 60 * 1000

type Stash<T> = { baseUpdatedAt: string; data: T; at: number }

let reloadingForNewBuild = false

/** True once a draft was stashed for a reload: beforeunload guards let it pass. */
export function isReloadingForNewBuild(): boolean {
  return reloadingForNewBuild
}

/** The build this page was loaded from (next.config.ts deploymentId = git SHA). */
export function currentBuildId(): string | null {
  const id = process.env.NEXT_DEPLOYMENT_ID
  return typeof id === 'string' && id.trim() !== '' ? id.trim() : null
}

/**
 * The commit of the build now live when it differs from this page's build,
 * else null (same build, unknown build, or the check failed).
 * `quick` skips the storage probe of /api/health, for periodic checks.
 */
export async function newerLiveBuildId(
  fetchImpl: typeof fetch = fetch,
  opts: { quick?: boolean } = {},
): Promise<string | null> {
  const current = currentBuildId()
  if (!current) return null
  try {
    const res = await fetchImpl(opts.quick ? '/api/health?quick=1' : '/api/health', { cache: 'no-store' })
    if (!res.ok) return null
    const body = (await res.json()) as { commit?: unknown }
    const live = body.commit
    if (typeof live !== 'string' || live === '' || live === 'unknown' || live === current) return null
    return live
  } catch {
    return null
  }
}

/** True when /api/health reports a different commit than this page's build. */
export async function newerBuildIsLive(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  return (await newerLiveBuildId(fetchImpl)) !== null
}

/*
 * Work a reload would lose (unsaved edits, a recording in progress). While any
 * is held, the "new version available" notice stays hidden, so the owner is
 * never offered a reload that would throw the work away. Each holder is one of
 * the screens that also warns on beforeunload.
 */
const updateHolds = new Set<string>()
const updateHoldListeners = new Set<() => void>()

function setUpdateHold(key: string, held: boolean): void {
  const had = updateHolds.has(key)
  if (held === had) return
  if (held) updateHolds.add(key)
  else updateHolds.delete(key)
  updateHoldListeners.forEach((fn) => fn())
}

/** True while some screen has work a reload would lose. */
export function isUpdateReloadHeld(): boolean {
  return updateHolds.size > 0
}

/** Calls `fn` whenever the hold changes; returns the unsubscribe. */
export function subscribeUpdateReloadHold(fn: () => void): () => void {
  updateHoldListeners.add(fn)
  return () => {
    updateHoldListeners.delete(fn)
  }
}

/** Holds back the "new version available" notice while `held` is true. */
export function useHoldUpdateReload(held: boolean): void {
  const key = useId()
  useEffect(() => {
    setUpdateHold(key, held)
  }, [key, held])
  useEffect(() => () => setUpdateHold(key, false), [key])
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function stashDraft<T>(key: string, baseUpdatedAt: string, data: T): boolean {
  const s = storage()
  if (!s) return false
  try {
    s.setItem(KEY_PREFIX + key, JSON.stringify({ baseUpdatedAt, data, at: Date.now() } satisfies Stash<T>))
    return true
  } catch {
    return false
  }
}

/**
 * Take (and remove) a stashed draft. Returns it only when it was based on the
 * server copy the editor just loaded (`baseUpdatedAt`) and is recent; a draft
 * based on an older copy would overwrite someone else's save, so it is dropped.
 */
export function takeDraft<T>(key: string, baseUpdatedAt: string): T | null {
  const s = storage()
  if (!s) return null
  try {
    const raw = s.getItem(KEY_PREFIX + key)
    if (!raw) return null
    s.removeItem(KEY_PREFIX + key)
    const stash = JSON.parse(raw) as Stash<T>
    if (stash.baseUpdatedAt !== baseUpdatedAt) return null
    if (typeof stash.at !== 'number' || Date.now() - stash.at > MAX_AGE_MS) return null
    return stash.data
  } catch {
    return null
  }
}

/**
 * Call after a failed save. When a newer build is live, stashes the draft and
 * reloads the page (returns true: the caller stops handling the failure).
 * Otherwise returns false and the caller shows its normal error.
 */
export async function recoverFromStaleBuild<T>(
  key: string,
  baseUpdatedAt: string,
  data: T,
  opts: { reload?: () => void; fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  if (!(await newerBuildIsLive(opts.fetchImpl))) return false
  if (!stashDraft(key, baseUpdatedAt, data)) return false
  reloadingForNewBuild = true
  ;(opts.reload ?? (() => window.location.reload()))()
  return true
}
