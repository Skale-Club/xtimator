/** Default calendar used for issuing offers and interpreting legacy deadlines. */
export const OFFER_EXPIRY_TIME_ZONE = 'America/New_York'

export const ESTIMATE_OFFER_TIME_ZONES = {
  [OFFER_EXPIRY_TIME_ZONE]: 'Eastern Time',
  'America/Chicago': 'Central Time',
  'America/Denver': 'Mountain Time',
  'America/Phoenix': 'Arizona Time',
  'America/Los_Angeles': 'Pacific Time',
  'America/Anchorage': 'Alaska Time',
  'America/Adak': 'Aleutian Time',
  'Pacific/Honolulu': 'Hawaii Time',
  'America/Puerto_Rico': 'Atlantic Time',
  'Pacific/Guam': 'Chamorro Time',
  'Pacific/Pago_Pago': 'Samoa Time',
} as const

export type EstimateOfferTimeZone = keyof typeof ESTIMATE_OFFER_TIME_ZONES

export function isEstimateOfferTimeZone(value: unknown): value is EstimateOfferTimeZone {
  return typeof value === 'string' && Object.hasOwn(ESTIMATE_OFFER_TIME_ZONES, value)
}

const dateOptions = {
  calendar: 'iso8601',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
} as const

const easternCalendar = new Intl.DateTimeFormat('en-US', {
  ...dateOptions,
  timeZone: OFFER_EXPIRY_TIME_ZONE,
})

export function offerCalendarDate(instant: Date, timeZone = OFFER_EXPIRY_TIME_ZONE): string {
  const formatter = timeZone === OFFER_EXPIRY_TIME_ZONE
    ? easternCalendar
    : new Intl.DateTimeFormat('en-US', { ...dateOptions, timeZone })
  const parts = formatter.formatToParts(instant)
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  return `${year?.padStart(4, '0')}-${month}-${day}`
}

/** Calendar dates from PostgreSQL are inclusive through midnight in the stored zone. */
export function isOfferExpired(
  validUntil: string | null | undefined,
  now = new Date(),
  timeZone: string | null | undefined = OFFER_EXPIRY_TIME_ZONE,
): boolean {
  return !!validUntil && offerCalendarDate(now, timeZone ?? OFFER_EXPIRY_TIME_ZONE) > validUntil
}
