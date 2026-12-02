// Filters of the project lists (dashboard "Recent projects" and the Projects
// page). Pure: the panel UI is components/projects/project-filter-fields.tsx.
// Groups combine with AND; options inside Status and Client interest with OR.

import type { EstimateListState, EstimateListStatus } from '@/lib/queries/estimate-list-status'
import { projectEstimateState } from '@/lib/projects/estimate-state'

export type InterestFilter = 'awaiting' | 'hot' | 'signing'

export interface ProjectListFilters {
  statuses: EstimateListState[]
  interest: InterestFilter[]
  clientId: string | null
  /** Created in the last N days. */
  days: number | null
  min: number | null
  max: number | null
}

export const NO_PROJECT_FILTERS: ProjectListFilters = {
  statuses: [],
  interest: [],
  clientId: null,
  days: null,
  min: null,
  max: null,
}

/** The estimate vocabulary (XTM-D-20261121-no-draft-state). */
export const STATUS_OPTIONS: ReadonlyArray<{ value: EstimateListState; label: string }> = [
  { value: 'unopened', label: 'Not opened yet' },
  { value: 'viewed', label: 'Viewed' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'declined', label: 'Declined' },
]

export const INTEREST_OPTIONS: ReadonlyArray<{ value: InterestFilter; label: string }> = [
  { value: 'awaiting', label: 'Opened, no answer yet' },
  { value: 'hot', label: 'Hot' },
  { value: 'signing', label: 'Started signing' },
]

export const PERIOD_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 7, label: 'Last 7 days' },
  { value: 30, label: 'Last 30 days' },
  { value: 90, label: 'Last 90 days' },
]

export interface FilterableProject {
  status: string
  total?: number | null
  created_at: string
  client?: { id: string } | null
  estimate_status?: EstimateListStatus | null
}

function matchesInterest(option: InterestFilter, status: EstimateListStatus | null | undefined): boolean {
  if (!status) return false
  if (option === 'awaiting') return status.openedNoAnswer
  if (option === 'hot') return status.hot
  return status.signStarted
}

export function matchesProjectFilters(
  project: FilterableProject,
  f: ProjectListFilters,
  now: number = Date.now(),
): boolean {
  if (f.statuses.length > 0) {
    const state = projectEstimateState(project)
    if (!state || !f.statuses.includes(state)) return false
  }
  if (f.interest.length > 0 && !f.interest.some((o) => matchesInterest(o, project.estimate_status))) return false
  if (f.clientId && project.client?.id !== f.clientId) return false
  if (f.days !== null && new Date(project.created_at).getTime() < now - f.days * 86_400_000) return false
  const total = project.total ?? 0
  if (f.min !== null && total < f.min) return false
  if (f.max !== null && total > f.max) return false
  return true
}

// URL params (prefixed: the Projects page already owns ?status= and ?client=).
const PARAMS = {
  statuses: 'f_status',
  interest: 'f_interest',
  clientId: 'f_client',
  days: 'f_days',
  min: 'f_min',
  max: 'f_max',
} as const

function parseList<T extends string>(raw: string | null, allowed: ReadonlyArray<{ value: T }>): T[] {
  const picked = new Set((raw ?? '').split(','))
  return allowed.map((o) => o.value).filter((value) => picked.has(value))
}

/** "1500" or "1500.5" to a number; anything else (empty, negative, text) is no limit. */
export function parseAmount(raw: string | null): number | null {
  const text = (raw ?? '').trim()
  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : null
}

/** Reads the filters from a query string; unknown values are dropped. */
export function readProjectFilters(params: { get(name: string): string | null } | null): ProjectListFilters {
  if (!params) return NO_PROJECT_FILTERS
  const days = Number(params.get(PARAMS.days))
  return {
    statuses: parseList(params.get(PARAMS.statuses), STATUS_OPTIONS),
    interest: parseList(params.get(PARAMS.interest), INTEREST_OPTIONS),
    clientId: params.get(PARAMS.clientId) || null,
    days: PERIOD_OPTIONS.some((o) => o.value === days) ? days : null,
    min: parseAmount(params.get(PARAMS.min)),
    max: parseAmount(params.get(PARAMS.max)),
  }
}

/** Writes the filters into `params` in place, removing the ones that are off. */
export function writeProjectFilters(params: URLSearchParams, f: ProjectListFilters): void {
  const values: Record<string, string> = {
    [PARAMS.statuses]: f.statuses.join(','),
    [PARAMS.interest]: f.interest.join(','),
    [PARAMS.clientId]: f.clientId ?? '',
    [PARAMS.days]: f.days === null ? '' : String(f.days),
    [PARAMS.min]: f.min === null ? '' : String(f.min),
    [PARAMS.max]: f.max === null ? '' : String(f.max),
  }
  for (const [name, value] of Object.entries(values)) {
    if (value) params.set(name, value)
    else params.delete(name)
  }
}
