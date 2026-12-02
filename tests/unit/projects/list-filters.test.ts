import { describe, it, expect } from 'vitest'
import {
  NO_PROJECT_FILTERS,
  STATUS_OPTIONS,
  matchesProjectFilters,
  parseAmount,
  readProjectFilters,
  writeProjectFilters,
  type FilterableProject,
  type ProjectListFilters,
} from '@/lib/projects/list-filters'
import type { EstimateListStatus } from '@/lib/queries/estimate-list-status'

const NOW = new Date('2026-12-01T12:00:00Z').getTime()

function est(over: Partial<EstimateListStatus> = {}): EstimateListStatus {
  return {
    estimateId: 'e', state: 'viewed', views: 1, lastViewedAt: null, respondedAt: null,
    hot: false, hotReasons: [], lastActivityAt: null, openedNoAnswer: true, signStarted: false, ...over,
  }
}
function project(over: Partial<FilterableProject> = {}): FilterableProject {
  return { status: 'sent', total: 1000, created_at: '2026-11-28T12:00:00Z', client: { id: 'c1' }, estimate_status: est(), ...over }
}
const match = (p: FilterableProject, f: Partial<ProjectListFilters>) =>
  matchesProjectFilters(p, { ...NO_PROJECT_FILTERS, ...f }, NOW)

describe('matchesProjectFilters', () => {
  it('uses the estimate vocabulary', () => {
    expect(STATUS_OPTIONS.map((o) => o.label)).toEqual(['Not opened yet', 'Viewed', 'Accepted', 'Declined'])
  })

  it('lets everything through without filters', () => {
    expect(match(project({ estimate_status: null, client: null, total: null }), {})).toBe(true)
  })

  it('matches any picked status, by estimate state and not project.status', () => {
    expect(match(project(), { statuses: ['viewed', 'accepted'] })).toBe(true)
    expect(match(project(), { statuses: ['accepted'] })).toBe(false)
    expect(match(project({ estimate_status: null }), { statuses: ['unopened'] })).toBe(false)
    expect(match(project({ status: 'awaiting_credits' }), { statuses: ['viewed'] })).toBe(false)
  })

  it('matches any picked interest', () => {
    expect(match(project(), { interest: ['awaiting'] })).toBe(true)
    expect(match(project(), { interest: ['hot'] })).toBe(false)
    expect(match(project({ estimate_status: est({ hot: true }) }), { interest: ['hot', 'signing'] })).toBe(true)
    expect(match(project({ estimate_status: null }), { interest: ['awaiting'] })).toBe(false)
  })

  it('combines groups with AND', () => {
    expect(match(project(), { statuses: ['viewed'], clientId: 'c1' })).toBe(true)
    expect(match(project(), { statuses: ['viewed'], clientId: 'c2' })).toBe(false)
  })

  it('limits by period and value, bounds included', () => {
    expect(match(project(), { days: 7 })).toBe(true)
    expect(match(project({ created_at: '2026-11-01T00:00:00Z' }), { days: 7 })).toBe(false)
    expect(match(project(), { min: 1000, max: 1000 })).toBe(true)
    expect(match(project(), { min: 1001 })).toBe(false)
    expect(match(project(), { max: 999 })).toBe(false)
    expect(match(project({ total: null }), { min: 1 })).toBe(false)
  })
})

describe('filters in the URL', () => {
  const full: ProjectListFilters = { statuses: ['viewed', 'declined'], interest: ['hot'], clientId: 'c1', days: 30, min: 100, max: 2500.5 }

  it('round-trips and leaves other params alone', () => {
    const params = new URLSearchParams('status=archived')
    writeProjectFilters(params, full)
    expect(readProjectFilters(params)).toEqual(full)
    writeProjectFilters(params, NO_PROJECT_FILTERS)
    expect(params.toString()).toBe('status=archived')
  })

  it('drops values it does not know', () => {
    const params = new URLSearchParams('f_status=draft,viewed&f_interest=x&f_days=5&f_min=-3&f_max=abc')
    expect(readProjectFilters(params)).toEqual({ ...NO_PROJECT_FILTERS, statuses: ['viewed'] })
    expect(readProjectFilters(null)).toEqual(NO_PROJECT_FILTERS)
  })

  it('reads amounts', () => {
    expect(parseAmount('0')).toBe(0)
    expect(parseAmount(' 1500.5 ')).toBe(1500.5)
    expect(parseAmount('')).toBeNull()
  })
})
