import 'server-only'
import type Stripe from 'stripe'
import type { requireServiceClient } from '@/lib/supabase/service'
import { notify } from '@/lib/notifications/dispatch'
import { notifyOps } from '@/lib/observability/ops-alert'
import { buildNotificationCopy } from '@/lib/notifications/copy'
import { formatMinorUnits } from '@/lib/money/currency'
import { getCanonicalBaseUrl } from '@/lib/utils/site-url'
import { buildEstimatePublicPath } from '@/lib/estimate/public-url'
import { projectEstimateHref } from '@/lib/projects/estimate-href'
import { changeOrderPublicPath } from '@/lib/change-orders/types'
import { assertCompanyWritable } from '@/lib/demo/guard'

/**
 * Connected-account Stripe webhook handler (Phase 70, plan 70-04).
 *
 * The discriminator between platform and Connect events is `event.account`:
 * present (acct_xxx) iff the event originated from a connected account.
 * The platform webhook entry point in `app/api/webhooks/stripe/route.ts`
 * branches on that field and delegates Connect events here.
 *
 * Events handled:
 *   - checkout.session.completed → mark estimate paid + fire 2 emails (legacy)
 *   - invoice.paid → mark invoices row paid by metadata.invoice_id + fire 2
 *     emails + payment.received notification (Phase 94, INVOICE-05)
 *   - invoice.voided / invoice.marked_uncollectible → mark invoices row
 *     void/uncollectible while preserving any recorded payment
 *   - invoice.payment_failed → leave invoices.status open, touch updated_at
 *     and log a warn (no EventType in the notification catalog fits this
 *     event, so no tenant notification is sent)
 *   - charge.refunded → payment.refunded notification (best effort) and, on
 *     the invoice path, refunded_cents/refunded_at on the invoices row (status
 *     stays paid); resolves via charge.invoice → invoices.stripe_invoice_id, falling
 *     back to the legacy estimates.stripe_payment_intent_id path
 *   - account.application.deauthorized → clear company connection
 *   - account.updated → sync display name / email AND Connect account health
 *     (stripe_charges_enabled, stripe_connect_disabled_reason,
 *     stripe_connect_status active/restricted — CONNECT-HEALTH-01, best effort)
 *   - other types → silently ignored
 *
 * Idempotency is enforced upstream in the route via the existing
 * `processed_stripe_events` ON CONFLICT insert — by the time we get here
 * the event id has already been claimed exactly once.
 */

type ServiceClient = ReturnType<typeof requireServiceClient>

async function readReferencedCompanyId(
  svc: ServiceClient,
  table: 'estimates' | 'invoices' | 'companies',
  column: string,
  value: string,
): Promise<string | null> {
  const { data, error } = await svc
    .from(table)
    .select(table === 'companies' ? 'id' : 'company_id')
    .eq(column, value)
    .maybeSingle()

  if (error) {
    throw new Error(
      `[stripe-webhook][connect] failed to resolve company from ${table}.${column}: ${error.message}`,
    )
  }

  const row = data as { id?: string | null; company_id?: string | null } | null
  return row?.company_id ?? row?.id ?? null
}

/**
 * Security boundary (Fix 2): Connect events are otherwise resolved by
 * attacker-controllable metadata (metadata.company_id, estimate_id,
 * invoice_id, charge.invoice, payment_intent — all values Stripe merely
 * echoes back from what WE set at creation time on OUR OWN Checkout
 * sessions/invoices, but nothing stops a malicious connected account from
 * emitting a crafted event with the same-shaped metadata pointing at a
 * DIFFERENT company). Every resolution path must be bound to the account that
 * actually emitted the signed event: read the resolved company's
 * `stripe_account_id` and compare it against `event.account`. A mismatch
 * means the event does not actually belong to that company — log a warn, fire
 * an ops alert (deduped per event id), and return null so the caller treats
 * this exactly like an unresolved event (dropped with a 200, no writes).
 */
async function assertEventOwnsCompany(
  svc: ServiceClient,
  companyId: string,
  event: Stripe.Event,
): Promise<string | null> {
  const { data, error } = await svc
    .from('companies')
    .select('stripe_account_id')
    .eq('id', companyId)
    .maybeSingle()

  if (error) {
    throw new Error(
      `[stripe-webhook][connect] failed to verify company/account ownership: ${error.message}`,
    )
  }

  const companyAccountId =
    (data as { stripe_account_id?: string | null } | null)?.stripe_account_id ?? null

  if (companyAccountId !== event.account) {
    // Invoice-scoped events (and refunds of an invoice payment) from a
    // PREVIOUSLY connected account are still honored: a company that switched
    // accounts must still get paid for, and see refunds of, an invoice issued
    // on the old one. The proof is OUR stored row, never the payload: the
    // invoices row found by metadata.invoice_id (invoice events) or by
    // stripe_invoice_id = charge.invoice (charge.refunded) must belong to this
    // company AND carry a stripe_account_id equal to the signed event.account.
    // Rows issued before that column existed have it null and never qualify.
    if (await invoiceRowProvesAccount(svc, companyId, event)) return companyId

    console.warn(
      '[stripe-webhook][connect] event.account does not match resolved company.stripe_account_id — dropping event:',
      'eventId=', event.id,
      'eventType=', event.type,
      'companyId=', companyId,
      'eventAccount=', event.account,
      'companyAccountId=', companyAccountId,
    )
    void notifyOps({
      kind: 'stripe_connect_account_mismatch',
      title: 'Stripe Connect event/company account mismatch',
      message: `event ${event.id} (${event.type}) claims company ${companyId} but that company's stripe_account_id is ${companyAccountId ?? 'null'}, not the emitting account ${event.account}`,
      severity: 'error',
      dedupeKey: event.id,
    })
    return null
  }

  return companyId
}

const INVOICE_SCOPED_EVENT_TYPES: readonly string[] = [
  'invoice.paid',
  'invoice.voided',
  'invoice.marked_uncollectible',
  'invoice.payment_failed',
]

function invoiceEventReference(invoice: Stripe.Invoice): { column: 'id' | 'stripe_invoice_id'; value: string } {
  return invoice.metadata?.invoice_id
    ? { column: 'id', value: invoice.metadata.invoice_id }
    : { column: 'stripe_invoice_id', value: invoice.id }
}

async function resolveInvoiceEventCompanyId(event: Stripe.Event, svc: ServiceClient): Promise<string | null> {
  const invoice = event.data.object as Stripe.Invoice
  const claimedCompanyId = invoice.metadata?.company_id ?? invoice.metadata?.companyId
  const ref = invoiceEventReference(invoice)
  if (!ref.value) return null
  const { data: row, error } = await svc.from('invoices')
    .select('company_id, stripe_account_id, stripe_invoice_id')
    .eq(ref.column, ref.value).maybeSingle()
  if (error) throw new Error(`[stripe-webhook][connect] could not resolve invoice: ${error.message}`)

  if (!row) {
    if (ref.column !== 'id' || !event.account) return null
    const linkedCompanyId = await readReferencedCompanyId(svc, 'companies', 'stripe_account_id', event.account)
    if (linkedCompanyId && (!claimedCompanyId || claimedCompanyId === linkedCompanyId)) {
      throw new Error(`[stripe-webhook][connect] invoice event ${event.id} is waiting for its app invoice row`)
    }
    return claimedCompanyId ? assertEventOwnsCompany(svc, claimedCompanyId, event) : null
  }
  if (row.stripe_invoice_id && row.stripe_invoice_id !== invoice.id) return null
  if (claimedCompanyId && claimedCompanyId !== row.company_id) {
    await assertEventOwnsCompany(svc, claimedCompanyId, event)
    return null
  }
  if (row.stripe_account_id === event.account && event.account) return row.company_id
  const verified = await assertEventOwnsCompany(svc, row.company_id, event)
  return row.stripe_account_id ? null : verified
}

async function invoiceRowProvesAccount(
  svc: ServiceClient,
  companyId: string,
  event: Stripe.Event,
): Promise<boolean> {
  if (!event.account) return false

  // Which stored row proves the account, and how we look it up. The lookup key
  // is the only payload value used; the proof is the row's own columns.
  let lookupColumn: 'id' | 'stripe_invoice_id'
  let lookupValue: string | undefined
  if (INVOICE_SCOPED_EVENT_TYPES.includes(event.type)) {
    const ref = invoiceEventReference(event.data.object as Stripe.Invoice)
    lookupColumn = ref.column
    lookupValue = ref.value
  } else if (event.type === 'charge.refunded') {
    const chargeInvoice = (event.data.object as { invoice?: string | Stripe.Invoice | null }).invoice
    lookupColumn = 'stripe_invoice_id'
    lookupValue = typeof chargeInvoice === 'string' ? chargeInvoice : chargeInvoice?.id
  } else {
    return false
  }
  if (!lookupValue) return false

  const { data, error } = await svc
    .from('invoices')
    .select('company_id, stripe_account_id')
    .eq(lookupColumn, lookupValue)
    .maybeSingle()
  if (error) {
    throw new Error(
      `[stripe-webhook][connect] failed to verify invoice/account ownership: ${error.message}`,
    )
  }
  const row = data as { company_id?: string | null; stripe_account_id?: string | null } | null
  return (
    !!row &&
    row.company_id === companyId &&
    !!row.stripe_account_id &&
    row.stripe_account_id === event.account
  )
}

/**
 * Resolve a Connect event using only Stripe-signed metadata/account fields or
 * referenced rows. Browser cookies are never authority for this machine path.
 * Every non-null result is verified against the emitting account before being
 * returned (Fix 2) — a caller can trust whatever this function hands back.
 */
export async function resolveConnectEventCompanyId(
  event: Stripe.Event,
  svc: ServiceClient,
): Promise<string | null> {
  if (INVOICE_SCOPED_EVENT_TYPES.includes(event.type)) {
    return resolveInvoiceEventCompanyId(event, svc)
  }
  const companyId = await resolveConnectEventCompanyIdRaw(event, svc)
  if (!companyId) return null
  return assertEventOwnsCompany(svc, companyId, event)
}

async function resolveConnectEventCompanyIdRaw(
  event: Stripe.Event,
  svc: ServiceClient,
): Promise<string | null> {
  const object = event.data.object as {
    metadata?: Record<string, string> | null
    payment_intent?: string | Stripe.PaymentIntent | null
    invoice?: string | Stripe.Invoice | null
  }
  const metadataCompanyId =
    object.metadata?.company_id ?? object.metadata?.companyId
  if (metadataCompanyId) return metadataCompanyId

  if (
    (event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded') &&
    object.metadata?.estimate_id
  ) {
    return readReferencedCompanyId(
      svc,
      'estimates',
      'id',
      object.metadata.estimate_id,
    )
  }

  if (event.type === 'charge.refunded') {
    const invoiceId =
      typeof object.invoice === 'string' ? object.invoice : object.invoice?.id
    if (invoiceId) {
      const companyId = await readReferencedCompanyId(
        svc,
        'invoices',
        'stripe_invoice_id',
        invoiceId,
      )
      if (companyId) return companyId
    }

    // Legacy pre-Phase-94 path — see handleChargeRefunded below.
    const paymentIntent =
      typeof object.payment_intent === 'string'
        ? object.payment_intent
        : object.payment_intent?.id
    if (paymentIntent) {
      return readReferencedCompanyId(
        svc,
        'estimates',
        'stripe_payment_intent_id',
        paymentIntent,
      )
    }
  }

  if (
    (event.type === 'account.application.deauthorized' ||
      event.type === 'account.updated') &&
    event.account
  ) {
    return readReferencedCompanyId(
      svc,
      'companies',
      'stripe_account_id',
      event.account,
    )
  }

  return null
}

export function connectEventRequiresCompanyResolution(
  event: Stripe.Event,
): boolean {
  return [
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'invoice.paid',
    'invoice.voided',
    'invoice.marked_uncollectible',
    'invoice.payment_failed',
    'charge.refunded',
    'account.application.deauthorized',
    'account.updated',
  ].includes(event.type)
}

export async function handleConnectEvent(
  event: Stripe.Event,
  _stripe: Stripe,
  svc: ServiceClient,
  trustedCompanyId?: string | null,
): Promise<void> {
  const companyId =
    trustedCompanyId === undefined
      ? await resolveConnectEventCompanyId(event, svc)
      : trustedCompanyId
  const denied = await assertCompanyWritable(companyId)
  if (denied) return
  if (!companyId && connectEventRequiresCompanyResolution(event)) return

  switch (event.type) {
    case 'checkout.session.completed':
    // A delayed method (ACH, bank debit) completes the session unpaid and
    // confirms later with async_payment_succeeded; the handler only marks the
    // estimate paid once session.payment_status says so.
    case 'checkout.session.async_payment_succeeded':
      // companyId is non-null here: checkout.session.completed is in
      // connectEventRequiresCompanyResolution's list, and the `!companyId &&
      // connectEventRequiresCompanyResolution(event)` guard above already
      // returned if it were null.
      await handleCheckoutSessionCompleted(event, svc, companyId as string)
      return

    case 'charge.refunded':
      // Phase 77 NOTIF-04 — payment.refunded notification (best-effort)
      await handleChargeRefunded(event, svc, companyId as string)
      return

    case 'account.application.deauthorized':
      await handleAccountDeauthorized(event, svc)
      return

    case 'account.updated':
      await handleAccountUpdated(event, svc)
      return

    case 'invoice.paid':
      // Phase 94 INVOICE-05 — a real Stripe Invoice (issued on the connected
      // account) was paid. Mark the matching `invoices` row paid by
      // metadata.invoice_id and reuse the payment-received + receipt emails
      // and the payment.received notification. The PLATFORM invoice.paid
      // (subscription renewals) is handled in handlePlatformEvent — that path
      // never reaches here because it carries no event.account.
      await handleInvoicePaid(event, svc, companyId as string)
      return

    case 'invoice.voided':
      await handleInvoiceStatusChange(event, svc, 'void', companyId as string)
      return

    case 'invoice.marked_uncollectible':
      await handleInvoiceStatusChange(event, svc, 'uncollectible', companyId as string)
      return

    case 'invoice.payment_failed':
      await handleInvoicePaymentFailed(event, svc, companyId as string)
      return

    default:
      // Other Connect events — accept and ignore so future Stripe additions
      // don't crash the handler.
      return
  }
}

// ------------------------------------------------------------------
// checkout.session.completed
// ------------------------------------------------------------------
async function handleCheckoutSessionCompleted(
  event: Stripe.Event,
  svc: ServiceClient,
  companyId: string
): Promise<void> {
  const session = event.data.object as Stripe.Checkout.Session
  const estimateId = session.metadata?.estimate_id
  if (!estimateId) {
    console.warn(
      '[stripe-webhook][connect] checkout.session.completed missing metadata.estimate_id'
    )
    return
  }

  // Only a confirmed payment marks the estimate paid. An unpaid completion
  // (delayed method still processing) waits for async_payment_succeeded.
  // A missing payment_status (older fixtures) is treated as paid, which is
  // what a card checkout always reports.
  if (session.payment_status && session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
    console.info(
      '[stripe-webhook][connect] checkout session not paid yet; waiting for async_payment_succeeded',
      session.id,
      session.payment_status,
    )
    return
  }

  // Single-shot update — dedup table upstream already prevented duplicate
  // event. Scoped to the TRUSTED companyId (Fix 2) — even if metadata.estimate_id
  // were somehow spoofed to point at another tenant's estimate, this write
  // cannot cross into a company the emitting account does not own.
  const { data: updated, error } = await svc
    .from('estimates')
    .update({
      payment_status: 'paid',
      stripe_checkout_session_id: session.id,
      stripe_payment_intent_id: session.payment_intent as string | null,
      paid_at: new Date(event.created * 1000).toISOString(),
      payment_amount_cents: session.amount_total,
    })
    .eq('id', estimateId)
    .eq('company_id', companyId)
    .select('id, company_id, project_id, share_token, public_slug_token, currency_code')
    .single()

  if (error || !updated) {
    throw new Error(`[stripe-webhook][connect] could not record Checkout payment for estimate ${estimateId}`)
  }

  // Look up company + project for the email payload.
  const [companyRes, projectRes] = await Promise.all([
    svc
      .from('companies')
      .select('email, name, stripe_account_display_name, user_id, slug')
      .eq('id', updated.company_id)
      .single(),
    svc
      .from('projects')
      .select('name')
      .eq('id', updated.project_id)
      .single(),
  ])

  if (companyRes.error || !companyRes.data) throw new Error('Could not load the payment receipt company')
  const company = companyRes.data as
    | {
        email: string | null
        name: string | null
        stripe_account_display_name: string | null
        user_id: string | null
        slug: string | null
      }
    | null
  if (projectRes.error) throw new Error('Could not load the payment receipt project')
  const project = projectRes.data as { name: string | null } | null

  // Dedicated payment emails are delivered through the durable receipt ledger.
  try {
    const amountUSD =
      typeof session.amount_total === 'number'
        ? formatMinorUnits(session.amount_total, updated.currency_code)
        : undefined
    const ctx = {
      amountUSD,
      projectName: project?.name ?? undefined,
    }
    const copy = buildNotificationCopy('payment.received', ctx)
    void notify({
      companyId: updated.company_id,
      userId: company?.user_id ?? null,
      eventType: 'payment.received',
      title: copy.title,
      body: copy.body,
      copyContext: ctx,
      linkUrl: projectEstimateHref(updated.project_id, updated.id),
      resourceType: 'estimate',
      resourceId: updated.id,
      channels: { inApp: true, email: false },
      metadata: { dedupe_key: event.id },
    })

    // Phase 175 (PLAT-01) — a customer paying a tenant via Stripe Connect is a
    // platform event, DISTINCT from a tenant paying Xtimator itself
    // (subscription_payment_received in app/api/webhooks/stripe/route.ts's
    // handlePlatformEvent). Sibling, fire-and-forget — never replaces notify().
    void notifyOps({
      kind: 'tenant_payment_received',
      title: `Payment received - ${company?.name ?? 'Unknown company'}`,
      message: `${amountUSD ? `$${amountUSD}` : 'Amount unknown'} - ${project?.name ?? 'Untitled project'} - estimate ${updated.id}`,
      severity: 'warning',
      dedupeKey: `tenant_payment_received:${event.id}`,
    })
  } catch {
    /* best-effort */
  }

  const customerEmail =
    session.customer_details?.email ?? session.customer_email ?? null
  const customerName = session.customer_details?.name ?? null

  const origin = getCanonicalBaseUrl()

  // Dynamic import keeps the email module out of the hot path when no events fire.
  const { sendPaymentReceivedEmail, sendPaymentReceiptEmail } = await import(
    '@/lib/email/payment-emails'
  )

  const ctx = {
    companyId,
    paymentKey: `${event.livemode ? 'live' : 'test'}/${event.account}/checkout/${session.id}`,
    amountCents: session.amount_total ?? 0,
    currencyCode: updated.currency_code,
    projectName: project?.name ?? 'Service estimate',
    estimateShareUrl: `${origin}${buildEstimatePublicPath(
      { slug: company?.slug ?? null, name: company?.name ?? 'Your service provider' },
      { id: updated.id, public_slug_token: updated.public_slug_token, share_token: updated.share_token, project_name: project?.name }
    )}`,
    businessName:
      company?.stripe_account_display_name ??
      company?.name ??
      'Your service provider',
    businessEmail: company?.email ?? '',
    customerEmail,
    customerName,
  }

  await settlePaymentReceipts(sendPaymentReceivedEmail(ctx), sendPaymentReceiptEmail(ctx))
}

// ------------------------------------------------------------------
// invoice.paid — Phase 94 INVOICE-05 (D-20/D-21)
//
// A real Stripe Invoice issued on the connected account was paid. We match it
// to our `invoices` row by `metadata.invoice_id` (set at creation by
// createConnectInvoice in Plan 94-02), mark it paid, then reuse the existing
// payment-received + receipt emails and the payment.received in-app
// notification — repointed from the estimate to the invoice snapshot.
//
// Idempotency is handled upstream by the processed_stripe_events insert in
// app/api/webhooks/stripe/route.ts, so by the time we run the event id has
// been claimed exactly once — no extra dedup needed here.
// ------------------------------------------------------------------
async function handleInvoicePaid(
  event: Stripe.Event,
  svc: ServiceClient,
  companyId: string
): Promise<void> {
  const invoice = event.data.object as Stripe.Invoice
  const ref = invoiceEventReference(invoice)
  const invoiceRowId = ref.value
  if (!invoiceRowId) return

  // Mark the invoices row paid (service client bypasses RLS). Scoped to the
  // TRUSTED companyId (Fix 2) so a spoofed metadata.invoice_id can never write
  // into another tenant's row. Read back the snapshot fields we need for the
  // email/notification payload. This write IS the purpose of the event — a DB
  // error throws (Fix 3) so the route clears the dedup row and Stripe retries,
  // rather than silently leaving a paid invoice marked unpaid forever.
  //
  // A missing row is recoverable when local persistence lags Stripe. Keep
  // the event pending so the inbox can retry it. Storing stripe_invoice_id covers an issue
  // whose final row update failed (the row stayed a draft with no Stripe id);
  // it is the id of the very invoice this trusted event is about.
  const { data: updated, error } = await svc
    .from('invoices')
    .update({
      status: 'paid',
      stripe_invoice_id: invoice.id,
      paid_at: new Date((invoice.status_transitions?.paid_at ?? event.created) * 1000).toISOString(),
      hosted_invoice_url: invoice.hosted_invoice_url ?? null,
      invoice_pdf_url: invoice.invoice_pdf ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq(ref.column, invoiceRowId)
    .eq('company_id', companyId)
    .select(
      'id, company_id, estimate_id, change_order_id, amount_cents, currency_code, project_name'
    )
    .maybeSingle()

  if (error) {
    throw new Error(
      `[stripe-webhook][connect] failed to mark invoice paid: ${error.message} invoiceRowId=${invoiceRowId}`
    )
  }
  if (!updated) {
    console.error(
      '[stripe-webhook][connect] invoice.paid matched no invoices row:',
      'invoiceRowId=',
      invoiceRowId,
      'stripeInvoiceId=',
      invoice.id
    )
    void notifyOps({
      kind: 'invoice_paid_unmatched',
      title: 'Stripe invoice paid but no matching invoice row',
      message: `event ${event.id}: stripe invoice ${invoice.id} was paid but invoices row ${invoiceRowId} was not found for company ${companyId}; the payment is not recorded`,
      severity: 'error',
      dedupeKey: event.id,
    })
    throw new Error(`[stripe-webhook][connect] invoice event ${event.id} is waiting for its app invoice row`)
  }

  // Look up company (for branding/email + notification user) and the estimate
  // (for the share-link URL) — mirrors handleCheckoutSessionCompleted's lookups.
  const [companyRes, estimateRes] = await Promise.all([
    svc
      .from('companies')
      .select('email, name, stripe_account_display_name, user_id, slug')
      .eq('id', updated.company_id)
      .single(),
    svc
      .from('estimates')
      .select('share_token, project_id, public_slug_token')
      .eq('id', updated.estimate_id)
      .single(),
  ])

  if (companyRes.error || !companyRes.data) throw new Error('Could not load the payment receipt company')
  const company = companyRes.data as
    | {
        email: string | null
        name: string | null
        stripe_account_display_name: string | null
        user_id: string | null
        slug: string | null
      }
    | null
  if (estimateRes.error) throw new Error('Could not load the payment receipt estimate')
  const estimate = estimateRes.data as
    | { share_token: string | null; project_id: string | null; public_slug_token: string | null }
    | null

  // Delivery 3 of XTM-CONTRACT-CO-01: a change order invoice links to the change
  // order (owner editor and client page), not to the parent estimate.
  let changeOrderShareToken: string | null = null
  if (updated.change_order_id) {
    const { data: coRow, error: changeOrderError } = await svc
      .from('change_orders')
      .select('share_token')
      .eq('id', updated.change_order_id)
      .eq('company_id', updated.company_id)
      .maybeSingle()
    if (changeOrderError) throw new Error('Could not load the payment receipt change order')
    changeOrderShareToken = (coRow as { share_token: string | null } | null)?.share_token ?? null
  }

  // Amount-mismatch guard: the immutable snapshot column (`invoices.amount_cents`,
  // written at issue time) can diverge from what Stripe actually collected —
  // a partial payment, or an orphaned InvoiceItem swept into this invoice by a
  // prior failed attempt (the double-charge class Fix 2 in invoice-service.ts
  // closes going forward, but this still guards every invoice.paid event,
  // including ones issued before that fix). Detect it via Stripe's own
  // `amount_paid` on the paid Invoice object, log + alert, and use the ACTUAL
  // amount in every tenant-facing surface below — the DB snapshot column itself
  // is never touched (it stays what was charged/intended at issue time).
  const actualAmountCents =
    typeof invoice.amount_paid === 'number' ? invoice.amount_paid : updated.amount_cents
  if (
    typeof invoice.amount_paid === 'number' &&
    invoice.amount_paid !== updated.amount_cents
  ) {
    console.warn(
      '[stripe-webhook][connect] invoice.paid amount_paid does not match invoices.amount_cents snapshot:',
      'invoiceRowId=',
      updated.id,
      'snapshotAmountCents=',
      updated.amount_cents,
      'stripeAmountPaid=',
      invoice.amount_paid
    )
    void notifyOps({
      kind: 'invoice_amount_mismatch',
      title: 'Stripe invoice amount mismatch',
      message: `invoice ${updated.id} (stripe ${invoice.id}) snapshot amount_cents=${updated.amount_cents} but Stripe amount_paid=${invoice.amount_paid}`,
      severity: 'error',
      dedupeKey: event.id,
    })
  }

  // Dedicated payment emails are delivered through the durable receipt ledger.
  // Amount comes from the INVOICE snapshot, corrected to Stripe's actual
  // amount_paid above when they diverge — never re-derived from the estimate.
  try {
    const amountUSD = formatMinorUnits(
      actualAmountCents,
      updated.currency_code
    )
    const ctx = {
      amountUSD,
      projectName: updated.project_name ?? undefined,
    }
    const copy = buildNotificationCopy('payment.received', ctx)
    void notify({
      companyId: updated.company_id,
      userId: company?.user_id ?? null,
      eventType: 'payment.received',
      title: copy.title,
      body: copy.body,
      copyContext: ctx,
      linkUrl: estimate?.project_id
        ? updated.change_order_id
          ? `/projects/${estimate.project_id}/change-orders/${updated.change_order_id}`
          : projectEstimateHref(estimate.project_id, updated.estimate_id)
        : undefined,
      resourceType: 'invoice',
      resourceId: updated.id,
      channels: { inApp: true, email: false },
      metadata: { dedupe_key: event.id },
    })

    // Phase 175 (PLAT-01) — same tenant_payment_received kind as the checkout
    // arm above (still the Connect/customer-pays-tenant path, NOT the platform
    // subscription path handled in app/api/webhooks/stripe/route.ts). Sibling,
    // fire-and-forget — never replaces notify().
    void notifyOps({
      kind: 'tenant_payment_received',
      title: `Payment received - ${company?.name ?? 'Unknown company'}`,
      message: `$${amountUSD} - ${updated.project_name ?? 'Untitled project'} - invoice ${updated.id}`,
      severity: 'warning',
      dedupeKey: `tenant_payment_received:${event.id}`,
    })
  } catch {
    /* best-effort */
  }

  // Stripe Invoice carries the customer contact directly (no Checkout session).
  const customerEmail = invoice.customer_email ?? null
  const customerName = invoice.customer_name ?? null

  const origin = getCanonicalBaseUrl()

  // Dynamic import keeps the email module out of the hot path when no events fire.
  const { sendPaymentReceivedEmail, sendPaymentReceiptEmail } = await import(
    '@/lib/email/payment-emails'
  )

  const ctx = {
    companyId,
    paymentKey: `${event.livemode ? 'live' : 'test'}/${event.account}/invoice/${invoice.id}`,
    amountCents: actualAmountCents,
    currencyCode: updated.currency_code,
    projectName: updated.project_name ?? 'Service estimate',
    estimateShareUrl: changeOrderShareToken
      ? `${origin}${changeOrderPublicPath(changeOrderShareToken)}`
      : estimate?.share_token
      ? `${origin}${buildEstimatePublicPath(
          { slug: company?.slug ?? null, name: company?.name ?? 'Your service provider' },
          { id: updated.estimate_id, public_slug_token: estimate.public_slug_token, share_token: estimate.share_token, project_name: updated.project_name }
        )}`
      : origin,
    businessName:
      company?.stripe_account_display_name ??
      company?.name ??
      'Your service provider',
    businessEmail: company?.email ?? '',
    customerEmail,
    customerName,
  }

  await settlePaymentReceipts(sendPaymentReceivedEmail(ctx), sendPaymentReceiptEmail(ctx))
}

// ------------------------------------------------------------------
// invoice.voided / invoice.marked_uncollectible — mirrors handleInvoicePaid's
// row resolution by metadata.invoice_id. No emails/notifications for these
// terminal statuses (unlike invoice.paid) — best-effort, never throws.
// ------------------------------------------------------------------
async function settlePaymentReceipts(business: Promise<void>, customer: Promise<void>): Promise<void> {
  const outcomes = await Promise.allSettled([business, customer])
  if (outcomes.some((outcome) => outcome.status === 'rejected')) {
    throw new Error('A payment receipt still needs delivery')
  }
}

async function handleInvoiceStatusChange(
  event: Stripe.Event,
  svc: ServiceClient,
  status: 'void' | 'uncollectible',
  companyId: string
): Promise<void> {
  const invoice = event.data.object as Stripe.Invoice
  const ref = invoiceEventReference(invoice)
  const invoiceRowId = ref.value
  if (!invoiceRowId) return

  // Terminal events can arrive out of order. Paid is absorbing, and an
  // older uncollectible event must never reopen a confirmed void.
  const { error } = await svc
    .from('invoices')
    .update({
      status,
      stripe_invoice_id: invoice.id,
      updated_at: new Date().toISOString(),
    })
    .eq(ref.column, invoiceRowId)
    .eq('company_id', companyId)
    .in('status', status === 'void' ? ['draft', 'open', 'uncollectible'] : ['draft', 'open'])

  if (error) {
    throw new Error(
      `[stripe-webhook][connect] failed to mark invoice ${status}: ${error.message} invoiceRowId=${invoiceRowId}`
    )
  }
}

// ------------------------------------------------------------------
// invoice.payment_failed — a payment attempt on the connected-account
// invoice failed. We deliberately leave invoices.status at 'open' (Stripe
// itself drives the eventual open → void/uncollectible transition via the
// sibling events above) but surface the failure via a warn log. No EventType
// in the notification catalog (lib/notifications/event-types.ts) fits a
// payment-failure on a tenant's customer invoice, so this is log-only —
// best-effort, never throws.
// ------------------------------------------------------------------
async function handleInvoicePaymentFailed(
  event: Stripe.Event,
  svc: ServiceClient,
  companyId: string
): Promise<void> {
  const invoice = event.data.object as Stripe.Invoice
  const ref = invoiceEventReference(invoice)
  const invoiceRowId = ref.value
  if (!invoiceRowId) return

  console.warn(
    '[stripe-webhook][connect] invoice.payment_failed — leaving invoices.status open:',
    'invoiceRowId=',
    invoiceRowId,
    'stripeInvoiceId=',
    invoice.id
  )

  // Scoped to the TRUSTED companyId (Fix 2). This touch is log-only/best-effort
  // (Stripe itself drives the open → void/uncollectible transition), so a DB
  // error here stays non-fatal — never throws.
  const { error } = await svc
    .from('invoices')
    .update({ updated_at: new Date().toISOString() })
    .eq(ref.column, invoiceRowId)
    .eq('company_id', companyId)

  if (error) {
    console.error(
      '[stripe-webhook][connect] invoice.payment_failed updated_at touch failed:',
      error,
      'invoiceRowId=',
      invoiceRowId
    )
  }
}

// ------------------------------------------------------------------
// charge.refunded — Phase 77 NOTIF-04 payment.refunded notification, plus the
// refund record on the invoices row (refunded_cents / refunded_at) for the
// invoice path. We never change `status` here: Stripe itself keeps a refunded
// invoice `paid`, and the contract math must keep counting it as billed.
//
// KNOWN LIMITATION: newer Stripe API versions no longer send `charge.invoice`
// on the Charge. Until the invoice is resolved through the invoice payment
// instead (needs a real Stripe test account to verify, so it is not guessed
// here), the Connect webhook endpoint must use an API version that still sends
// `charge.invoice`; otherwise refunds fall through to the legacy path below and
// are neither recorded nor notified for invoice payments.
// ------------------------------------------------------------------
async function handleChargeRefunded(
  event: Stripe.Event,
  svc: ServiceClient,
  companyId: string
): Promise<void> {
  // Stripe's TS types dropped Charge.invoice in favor of Invoice.payments, but
  // the webhook payload can still carry it (older/pinned API versions) — cast
  // through an intersection rather than losing Stripe.Charge's other fields.
  const charge = event.data.object as Stripe.Charge & {
    invoice?: string | Stripe.Invoice | null
  }
  const invoiceId =
    typeof charge.invoice === 'string' ? charge.invoice : (charge.invoice?.id ?? null)

  if (invoiceId) {
    await handleChargeRefundedViaInvoice(event, svc, charge, invoiceId, companyId)
    return
  }

  // Legacy pre-Phase-94 path — refunds against Checkout sessions created by
  // the removed legacy pay-route, which wrote stripe_payment_intent_id
  // directly onto `estimates` (no `invoices` row, no charge.invoice link).
  const piId = (charge.payment_intent as string | null) ?? null
  if (!piId) return

  const { data: estimate } = await svc
    .from('estimates')
    .select('id, company_id, project_id, currency_code')
    .eq('stripe_payment_intent_id', piId)
    .maybeSingle()

  const est = estimate as
    | { id: string; company_id: string; project_id: string; currency_code: string | null }
    | null
  if (!est) return

  const { data: company } = await svc
    .from('companies')
    .select('user_id')
    .eq('id', est.company_id)
    .single()

  const { data: project } = await svc
    .from('projects')
    .select('name')
    .eq('id', est.project_id)
    .single()

  const refundedCents = charge.amount_refunded ?? 0
  const amountUSD =
    typeof refundedCents === 'number'
      ? formatMinorUnits(refundedCents, est.currency_code)
      : undefined

  try {
    const ctx = {
      amountUSD,
      projectName: (project as { name?: string } | null)?.name ?? undefined,
    }
    const copy = buildNotificationCopy('payment.refunded', ctx)
    void notify({
      companyId: est.company_id,
      userId: (company as { user_id?: string | null } | null)?.user_id ?? null,
      eventType: 'payment.refunded',
      title: copy.title,
      body: copy.body,
      copyContext: ctx,
      linkUrl: projectEstimateHref(est.project_id, est.id),
      resourceType: 'estimate',
      resourceId: est.id,
      channels: { inApp: true, email: true },
      metadata: { dedupe_key: event.id },
    })
  } catch {
    /* best-effort */
  }
}

// ------------------------------------------------------------------
// charge.refunded — Phase 94+ path. Resolves the `invoices` row via
// charge.invoice → invoices.stripe_invoice_id and fires payment.refunded
// using the invoice snapshot's project_name (no extra estimates/projects
// lookup needed — the invoices row already carries that snapshot, mirroring
// handleInvoicePaid). The notification is best-effort; recording the refund on
// the row is the purpose of the event and throws on a database error.
// ------------------------------------------------------------------
async function handleChargeRefundedViaInvoice(
  event: Stripe.Event,
  svc: ServiceClient,
  charge: Stripe.Charge,
  stripeInvoiceId: string,
  companyId: string
): Promise<void> {
  const { data: invoiceRow } = await svc
    .from('invoices')
    .select('id, company_id, project_name, currency_code')
    .eq('stripe_invoice_id', stripeInvoiceId)
    .maybeSingle()

  const inv = invoiceRow as
    | {
        id: string
        company_id: string
        project_name: string | null
        currency_code: string | null
      }
    | null
  if (!inv) return
  // The row was found by an id the payload carries; it must be the TRUSTED
  // company's, or this event is not ours to record.
  if (inv.company_id !== companyId) return

  // Record the refund. charge.amount_refunded is cumulative, so writing it is
  // idempotent across duplicate and out-of-order deliveries. Scoped to the
  // TRUSTED companyId. `status` is deliberately untouched (see the header).
  const total = (charge as Stripe.Charge & { invoice_refunded_total?: number }).invoice_refunded_total ?? charge.amount_refunded
  if (typeof total === 'number') {
    const { error } = await svc.rpc('record_invoice_refund', {
      p_company_id: companyId, p_invoice_id: inv.id, p_refunded_cents: Math.max(0, total),
    })
    if (error) throw new Error('Could not persist invoice refund')
  }

  const { data: company } = await svc
    .from('companies')
    .select('user_id')
    .eq('id', inv.company_id)
    .single()

  const refundedCents = charge.amount_refunded ?? 0
  const amountUSD =
    typeof refundedCents === 'number'
      ? formatMinorUnits(refundedCents, inv.currency_code)
      : undefined

  try {
    const ctx = {
      amountUSD,
      projectName: inv.project_name ?? undefined,
    }
    const copy = buildNotificationCopy('payment.refunded', ctx)
    void notify({
      companyId: inv.company_id,
      userId: (company as { user_id?: string | null } | null)?.user_id ?? null,
      eventType: 'payment.refunded',
      title: copy.title,
      body: copy.body,
      copyContext: ctx,
      resourceType: 'invoice',
      resourceId: inv.id,
      channels: { inApp: true, email: true },
      metadata: { dedupe_key: event.id },
    })
  } catch {
    /* best-effort */
  }
}

// ------------------------------------------------------------------
// account.application.deauthorized — user disconnected from Stripe side
// ------------------------------------------------------------------
async function handleAccountDeauthorized(
  event: Stripe.Event,
  svc: ServiceClient
): Promise<void> {
  const acctId = event.account
  if (!acctId) {
    console.warn('[stripe-webhook][connect] deauth event missing event.account')
    return
  }
  const { error } = await svc
    .from('companies')
    .update({
      stripe_account_id: null,
      stripe_connect_status: 'disconnected',
      // Account health belongs to the account that just went away.
      stripe_charges_enabled: null,
      stripe_connect_disabled_reason: null,
    })
    .eq('stripe_account_id', acctId)
  if (error) {
    console.error(
      '[stripe-webhook][connect] account.application.deauthorized update failed:',
      error
    )
    throw new Error('Could not persist Connect deauthorization')
  }
}

// ------------------------------------------------------------------
// account.updated — sync display fields AND Connect account health
// (CONNECT-HEALTH-01, Fix 1).
//
// Before this fix, only display_name/email were synced, so
// stripe_connect_status never left 'active' once a company connected — even
// after Stripe restricted the account (failed verification, a rejected
// review, a paused capability, ...). paymentsEnabled() stayed green on a
// restricted account and tenants kept issuing invoices nobody could pay.
//
// Now also reads account.charges_enabled + account.requirements?.disabled_reason
// and writes stripe_charges_enabled / stripe_connect_disabled_reason /
// stripe_connect_status ('active' when charges are enabled, else
// 'restricted'). The write is matched on `event.account` — the Stripe-signed,
// verified account id — never `account.id` off the event payload body,
// mirroring handleAccountDeauthorized. A `.neq('stripe_connect_status',
// 'disconnected')` guard ensures this can never resurrect a company the
// tenant (or account.application.deauthorized) already disconnected — Stripe
// can still emit a stray account.updated after deauth, and it must stay a
// no-op.
// ------------------------------------------------------------------
async function handleAccountUpdated(
  event: Stripe.Event,
  svc: ServiceClient
): Promise<void> {
  const acctId = event.account
  if (!acctId) {
    console.warn('[stripe-webhook][connect] account.updated missing event.account')
    return
  }

  const account = event.data.object as Stripe.Account
  const display =
    account.settings?.dashboard?.display_name ??
    account.business_profile?.name ??
    null
  const chargesEnabled = account.charges_enabled === true
  const disabledReason = account.requirements?.disabled_reason ?? null

  const updates: Record<string, string | boolean | null> = {
    stripe_charges_enabled: chargesEnabled,
    stripe_connect_disabled_reason: disabledReason,
    stripe_connect_status: chargesEnabled ? 'active' : 'restricted',
  }
  if (account.email) updates.stripe_account_email = account.email
  if (display) updates.stripe_account_display_name = display

  const { error } = await svc
    .from('companies')
    .update(updates)
    .eq('stripe_account_id', acctId)
    .in('stripe_connect_status', ['active', 'restricted'])
  if (error) {
    console.error(
      '[stripe-webhook][connect] account.updated sync failed:',
      error
    )
    throw new Error('Could not persist Connect account health')
  }
}
