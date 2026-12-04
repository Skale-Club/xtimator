import { describe, expect, it, vi } from 'vitest'
import { newEstimateValidity } from '@/lib/estimate/document-blocks'
import { isOfferExpired } from '@/lib/estimate/offer-expiry'

describe('commercial offer deadline', () => {
  it.each([
    ['2026-01-15', '2026-01-16T04:59:59.999Z', '2026-01-16T05:00:00Z'],
    ['2026-03-08', '2026-03-09T03:59:59.999Z', '2026-03-09T04:00:00Z'],
    ['2026-11-01', '2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00Z'],
  ])('accepts through the end of %s on the Eastern calendar', (day, before, after) => {
    expect(isOfferExpired(day, new Date(before))).toBe(false)
    expect(isOfferExpired(day, new Date(after))).toBe(true)
  })

  it('evaluates the issuing zone even when other calendars have passed midnight', () => {
    const instant = new Date('2026-08-10T04:00:00Z')
    expect(isOfferExpired('2026-08-09', instant, 'America/New_York')).toBe(true)
    expect(isOfferExpired('2026-08-09', instant, 'America/Los_Angeles')).toBe(false)
  })

  it('allows an offer with no deadline', () => {
    expect(isOfferExpired(null, new Date('2050-01-01T00:00:00Z'))).toBe(false)
  })

  it('copies the business zone and starts validity on that calendar date', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-08-10T04:00:00Z'))
      expect(newEstimateValidity(14, 'America/Los_Angeles')).toEqual({
        valid_until: '2026-08-23', valid_until_time_zone: 'America/Los_Angeles',
      })
      expect(newEstimateValidity(14, undefined)).toEqual({
        valid_until: '2026-08-24', valid_until_time_zone: 'America/New_York',
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
