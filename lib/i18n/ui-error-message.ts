/** Choose an existing UI message; leave unexpected provider details in diagnostics. */
export function pickUiError<const Known extends string, const Fallback extends string>(
  error: unknown,
  known: readonly Known[],
  fallback: Fallback,
): Known | Fallback {
  if (error === fallback) return fallback
  const message = known.find(candidate => candidate === error)
  if (message) return message
  // The fallback is reviewed product copy. Raw API/provider messages may
  // contain customer data or credentials; server logs retain the diagnostics.
  if (error) console.warn('[ui-error]', fallback)
  return fallback
}

export const BILLING_SESSION_ERRORS = [
  'Too many billing requests. Please try again shortly.',
  'Only the company owner can manage billing.',
  'Subscriptions are not available yet. Please try again later.',
  'Could not verify your current subscription. Please try again.',
  'Already on this plan',
  'Could not open the plan-change portal. Please try again or contact support.',
  'No active Stripe subscription found',
] as const

export const ISSUE_INVOICE_ERRORS = [
  'Stripe is not connected',
  'Only the company owner can issue invoices.',
  'Estimate not found',
  'Change order not found',
  'Only the current version of an estimate can be invoiced.',
  'Online payments are not available for this account.',
  'Turn on online payments in Settings → Client actions before issuing invoices.',
  'Connect a Stripe account in Settings → Client actions before issuing invoices.',
  'Too many invoices in a short time. Please try again later.',
  'Online payments are temporarily unavailable. Please contact support.',
  'Could not verify online payments. Please try again later.',
  'Could not check pending invoices. Please try again.',
  'The original invoice is being recovered. Please retry; do not issue a replacement.',
  'The original invoice is being recovered. Please try again.',
  'Only an approved change order can be invoiced.',
  "A credit can't be invoiced on its own. It lowers the balance invoice instead.",
  'This change order already has an invoice. Void it before issuing another.',
  'Nothing left to invoice.',
  "Add an email address to this project's client before issuing an invoice.",
] as const
