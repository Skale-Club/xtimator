import 'server-only'
import type Stripe from 'stripe'
import { getStripeClient } from '@/lib/billing/stripe-client'

const IDEMPOTENCY_REPLAY_MS = 23 * 60 * 60 * 1000

function canReplay(at: string): boolean {
  return Date.now() - Date.parse(at) < IDEMPOTENCY_REPLAY_MS
}

type InvoiceProgress = { stripeInvoiceId: string; stripeCustomerId: string | null }

function invoiceResult(invoice: Stripe.Invoice) {
  return {
    stripeInvoiceId: invoice.id,
    stripeCustomerId: typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null,
    hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
    invoicePdfUrl: invoice.invoice_pdf ?? null,
    status: invoice.status ?? 'draft',
    number: invoice.number ?? null,
    paidAt: invoice.status_transitions?.paid_at
      ? new Date(invoice.status_transitions.paid_at * 1000).toISOString()
      : null,
  }
}

export async function readConnectInvoice(stripeAccountId: string, stripeInvoiceId: string) {
  const stripe = await getStripeClient()
  return invoiceResult(await stripe.invoices.retrieve(stripeInvoiceId, {}, { stripeAccount: stripeAccountId }))
}

/**
 * Phase 94 (INVOICE-03) — Stripe Connect invoice creation.
 *
 * Issues a real Stripe Invoice on the company's CONNECTED account via Direct
 * Charges, mirroring the Phase 70 pay-route invariants:
 *   - every connected-account call passes `{ stripeAccount }` in the SDK
 *     request options, outside the body
 *   - the InvoiceItem is amount-based (no `price_data` / Price object)
 *   - the Invoice uses `collection_method: 'send_invoice'` + `days_until_due`
 *     so the customer receives a hosted "guia de pagamento" (page + PDF + email
 *     + automatic reminders)
 *   - `metadata.invoice_id` (our invoices-row PK) + `metadata.company_id` route
 *     the `invoice.paid` webhook back to the right row
 *   - the platform application fee (FEE-01) rides on the INVOICE object via
 *     `application_fee_amount`, and ONLY when `applicationFeeCents > 0` — Stripe
 *     rejects a 0 fee (Pitfall 1), so a 0 omits the field and yields 100% to the
 *     connected account. The fee is NEVER an InvoiceItem field (Pitfall 2).
 *   - a stable `idempotencyKey` guards every create against double-issue on retry
 *     (Pitfall 5)
 *   - an existing customer id is reused when present (D-14)
 *
 * Fix 2 (double-charge guard): the Invoice is created BEFORE the InvoiceItem,
 * with `pending_invoice_items_behavior: 'exclude'`, and the InvoiceItem is
 * created with `invoice: invoice.id` attached explicitly. The old order (item
 * -> invoice with `pending_invoice_items_behavior: 'include'`) meant an
 * orphaned item left over from a failed prior attempt on the SAME reused
 * customer got silently swept into the next invoice — the customer got billed
 * twice while our `invoices` row recorded only one issue. Creating the invoice
 * first and attaching the item to it by id makes every issue self-contained:
 * nothing floating on the customer can leak into it, and it can never leak
 * into a future one either. `sendInvoice` now also carries its own
 * `idempotencyKey` (it previously had none).
 */
export async function createConnectInvoice(opts: {
  stripeAccountId: string
  customerEmail: string | null
  customerName: string | null
  existingCustomerId: string | null
  amountCents: number
  currencyCode: string
  description: string
  metadata: { invoice_id: string; company_id: string }
  daysUntilDue: number
  idempotencyBase: string
  applicationFeeCents: number // FEE-01: platform fee in cents; 0 means omit (Stripe rejects $0)
  existingInvoiceId?: string | null
  createdAt?: string
  sendRequestedAt?: string | null
  onSendRequested?: (requestedAt: string) => Promise<string>
  onProgress?: (progress: InvoiceProgress) => Promise<void>
}) {
  const stripe = await getStripeClient()
  const reqOpt = { stripeAccount: opts.stripeAccountId } // Direct Charges (D-11)
  const replaySafe = !opts.createdAt || canReplay(opts.createdAt)
  if (!opts.existingInvoiceId && !replaySafe) {
    // Creation's idempotency window has elapsed. Search only; never create a
    // replacement while the first remote invoice's existence is uncertain.
    const found = await stripe.invoices.search({ query: `metadata['invoice_id']:'${opts.metadata.invoice_id}'`, limit: 100 }, reqOpt)
    if (found.data.length !== 1) throw new Error('The original invoice needs support verification before retrying.')
    opts = { ...opts, existingInvoiceId: found.data[0].id }
  }
  const previous = opts.existingInvoiceId
    ? await stripe.invoices.retrieve(opts.existingInvoiceId, {}, reqOpt)
    : null

  // Retrieve the existing Stripe customer ID from the invoice itself during
  // recovery. Only a brand new invoice can require a new Stripe customer.
  const customerId = previous
    ? invoiceResult(previous).stripeCustomerId
    : opts.existingCustomerId ?? (
      await stripe.customers.create(
        { email: opts.customerEmail ?? undefined, name: opts.customerName ?? undefined },
        { ...reqOpt, idempotencyKey: `${opts.idempotencyBase}_cust` },
      )
    ).id

  // 2. Invoice FIRST — draft, manual collection (send_invoice) + days_until_due
  //    + routing metadata. `pending_invoice_items_behavior: 'exclude'` (Fix 2)
  //    means nothing floating on the customer (e.g. an orphaned item from a
  //    prior failed attempt) can get swept into THIS invoice — the InvoiceItem
  //    below is attached to it explicitly by id instead.
  const invoice = previous ?? await stripe.invoices.create(
    {
      customer: customerId ?? undefined,
      collection_method: 'send_invoice',
      days_until_due: opts.daysUntilDue,
      pending_invoice_items_behavior: 'exclude',
      metadata: opts.metadata,
      // FEE-01: omit when 0 — Stripe rejects a $0 application fee (Pitfall 1).
      // The { stripeAccount } reqOpt already supplies the Direct-Charge header.
      ...(opts.applicationFeeCents > 0
        ? { application_fee_amount: opts.applicationFeeCents }
        : {}),
    },
    { ...reqOpt, idempotencyKey: `${opts.idempotencyBase}_inv` },
  )
  await opts.onProgress?.({ stripeInvoiceId: invoice.id, stripeCustomerId: customerId })

  const output = (current: Stripe.Invoice) => ({
    ...invoiceResult(current),
    stripeCustomerId: customerId,
  })
  if (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'uncollectible') {
    return output(invoice)
  }

  if (invoice.status !== 'open') {
    if (!customerId) throw new Error('The invoice customer needs support verification before retrying.')
    // Attach the item only while the invoice is still a draft. On an older
    // draft, inspect the actual lines before using the create key again.
    let itemExists = false
    if (!replaySafe) {
      for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 }, reqOpt)) {
        if (itemExists || line.metadata?.invoice_row_id !== opts.metadata.invoice_id || line.amount !== opts.amountCents) {
          throw new Error('Invoice items need support verification before retrying.')
        }
        itemExists = true
      }
    }
    if (!itemExists) await stripe.invoiceItems.create(
      {
        customer: customerId,
        invoice: invoice.id,
        amount: opts.amountCents,
        currency: opts.currencyCode.toLowerCase(),
        description: opts.description,
        metadata: { invoice_row_id: opts.metadata.invoice_id },
      },
      { ...reqOpt, idempotencyKey: `${opts.idempotencyBase}_item` },
    )

    const finalized = await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: false }, {
      ...reqOpt, idempotencyKey: `${opts.idempotencyBase}_finalize`,
    })
    if (finalized.status !== 'open') return output(finalized)
  }

  // Stripe reports an invoice as open as soon as it is finalized. Persist
  // when an email may first have been requested before calling sendInvoice.
  // An older reservation with an open invoice and no marker might have sent
  // with the old code, so use its creation time as a conservative bound.
  const earliestRequest = opts.sendRequestedAt ??
    (invoice.status === 'open' && opts.createdAt ? opts.createdAt : new Date().toISOString())
  if (!canReplay(earliestRequest)) throw new Error('Invoice delivery needs support verification before retrying.')
  const requestedAt = await opts.onSendRequested?.(earliestRequest) ?? earliestRequest
  if (!canReplay(requestedAt)) throw new Error('Invoice delivery needs support verification before retrying.')
  const sent = await stripe.invoices.sendInvoice(invoice.id, {}, {
    ...reqOpt,
    idempotencyKey: `${opts.idempotencyBase}_send`,
  })

  return output(sent)
}
