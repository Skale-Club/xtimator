export const SAAS_SALES_MODES = ['closed', 'pilot', 'open'] as const
export type SaasSalesMode = (typeof SAAS_SALES_MODES)[number]
export type SaasSalesConfig = { mode: SaasSalesMode; pilotCompanyIds: string[] }


export const SAAS_SALES_CLOSED_MESSAGE = 'New billing purchases are temporarily unavailable.'

export const SAAS_MANAGEMENT_PORTAL_UNAVAILABLE_MESSAGE =
  'Subscription management is temporarily unavailable. Email support@xtimator.com to update your payment method or cancel.'
