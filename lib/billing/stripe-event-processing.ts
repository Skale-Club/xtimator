import 'server-only'
import type Stripe from 'stripe'
import { queueMarketingConversion } from '@/lib/marketing/conversions/queue'
import { readPeriodEnd, resolvePendingCancelAt, SEAT_ITEM_METADATA_KIND } from '@/lib/billing/stripe-client'
import {
  connectEventRequiresCompanyResolution,
  handleConnectEvent,
  resolveConnectEventCompanyId,
} from '@/lib/billing/connect-webhook'
import { requireServiceClient } from '@/lib/supabase/service'
import { dispatchXphereSync } from '@/lib/integrations/xphere/dispatch'
import { grantCredits, grantMonthlyLot, closeMonthlyLots } from '@/lib/billing/credit-ledger'
import { topupExpiresAt } from '@/lib/billing/credit-window'
import { getBillingConfig } from '@/lib/billing/billing-config'
import { resolveTierFromPriceId } from '@/lib/billing/stripe-price-map'
import { notifyOps } from '@/lib/observability/ops-alert'
import { assertCompanyWritable } from '@/lib/demo/guard'
import { accrueCommissionForInvoice, reverseCommissionForInvoice } from '@/lib/affiliates/accrual'

import { resolveChargeInvoiceId, successfulRefundedCents, successfulInvoiceRefundedCents } from '@/lib/billing/stripe-refund-resolution'
import { claimStripeEvent, finishStripeEvent } from '@/lib/billing/stripe-event-inbox'
import { completeCreditPurchase } from '@/lib/billing/operations'

/** Only called after a verified webhook or authenticated Stripe Event retrieval. */
export async function processVerifiedStripeEvent(event: Stripe.Event, stripe: Stripe): Promise<Response> {
  const svc = requireServiceClient()
  let resolvedCompanyId: string | null = null
  let resolutionError: { cause: unknown } | undefined
  const received = event
  try {
    event = await normalizeRefund(event, stripe)
    resolvedCompanyId = event.account
      ? await resolveConnectEventCompanyId(event, svc)
      : await resolvePlatformEventCompanyId(event, svc, stripe)
    if (await assertCompanyWritable(resolvedCompanyId)) return new Response('Demo company event ignored', { status: 200 })
  } catch (cause) {
    // A failed lookup is durable pending work, not permission to act.
    resolutionError = { cause }
  }

  let claim: Awaited<ReturnType<typeof claimStripeEvent>>
  try { claim = await claimStripeEvent(svc, received) } catch { return new Response('Internal error', { status: 500 }) }
  if (claim.state === 'completed') return new Response('Already processed', { status: 200 })
  if (claim.state === 'busy') return new Response('Event processing', { status: 503 })

  try {
    if (resolutionError) throw resolutionError.cause
    await processClaimedEvent(event, stripe, svc, resolvedCompanyId)
    await finishStripeEvent(svc, event.id, claim.token, true)
  } catch (err) {
    console.error('[Stripe] event processing failed:', event.id, err instanceof Error ? err.message : 'Unknown failure')
    try { await finishStripeEvent(svc, event.id, claim.token, false) } catch { /* lease expiry permits recovery */ }
    return new Response('Internal error', { status: 500 })
  }
  return new Response('OK', { status: 200 })
}

async function normalizeRefund(event: Stripe.Event, stripe: Stripe): Promise<Stripe.Event> {
  if (['refund.created', 'refund.updated', 'refund.failed'].includes(event.type)) {
    const refund = event.data.object as Stripe.Refund
    const chargeId = typeof refund.charge === 'string' ? refund.charge : refund.charge?.id
    if (!chargeId) throw new Error('Refund charge unavailable')
    const charge = await stripe.charges.retrieve(chargeId, {}, event.account ? { stripeAccount: event.account } : {})
    event = { ...event, type: 'charge.refunded', data: { ...event.data, object: charge } } as Stripe.Event
  }
  if (event.type === 'charge.refunded') {
    const charge = event.data.object as Stripe.Charge
    const invoice = await resolveChargeInvoiceId(charge, stripe, event.account)
    const refundIds: string[] = []
    const amount_refunded = await successfulRefundedCents(charge, stripe, event.account, refundIds)
    const invoice_refunded_total = invoice && event.account
      ? await successfulInvoiceRefundedCents(invoice, stripe, event.account) : undefined
    event = { ...event, data: { ...event.data, object: { ...charge, invoice, amount_refunded, invoice_refunded_total, successful_refund_ids: refundIds } } } as Stripe.Event
  }
  return event
}

async function processClaimedEvent(
  event: Stripe.Event,
  stripe: Stripe,
  svc: ReturnType<typeof requireServiceClient>,
  resolvedCompanyId: string | null,
): Promise<void> {
  if (!resolvedCompanyId && requiresCompanyResolution(event)) {
    const object = event.data.object as { metadata?: Stripe.Metadata | null; mode?: string; subscription?: unknown; parent?: { type?: string } | null }
    // Connected accounts can invoice outside Xtimator. The account authorization
    // resolver rejects events that do not prove ownership of an app record.
    if (event.account) return
    const relevant = object.metadata?.companyId || object.metadata?.company_id ||
      (event.type === 'invoice.paid' && (object.subscription || object.parent?.type === 'subscription_details')) ||
      (event.type === 'checkout.session.completed' && object.mode === 'subscription' && object.subscription)
    if (!relevant) return
    await notifyOps({
      kind: 'stripe_event_unresolved',
      title: 'Stripe event could not be mapped to a company',
      message: `${event.type} ${event.id}`,
      severity: 'warning',
      dedupeKey: `stripe_event_unresolved:${event.id}`,
    })
    throw new Error('Signed Xtimator event is awaiting company resolution')
  }
  await handleStripeEvent(event, stripe, svc, resolvedCompanyId)
}

// ------------------------------------------------------------------
// Top-level dispatch: Connect events carry `event.account` (acct_xxx);
// platform (subscription) events do not. Plan 70-04 wires the Connect
// branch — existing platform event handling is untouched (zero regression).
// ------------------------------------------------------------------
async function handleStripeEvent(
  event: Stripe.Event,
  stripe: Stripe,
  svc: ReturnType<typeof requireServiceClient>,
  resolvedCompanyId: string | null,
): Promise<void> {
  if (event.account) {
    return handleConnectEvent(event, stripe, svc, resolvedCompanyId)
  }
  return handlePlatformEvent(event, stripe, svc, resolvedCompanyId)
}

async function readMappedCompanyId(
  svc: ReturnType<typeof requireServiceClient>,
  column: 'stripe_subscription_id' | 'stripe_customer_id',
  value: string,
): Promise<string | null> {
  const { data, error } = await svc
    .from('companies')
    .select('id')
    .eq(column, value)
    .maybeSingle()

  if (error) {
    throw new Error(
      `[Stripe] company lookup failed for ${column}: ${error.message}`,
    )
  }

  return (data as { id?: string | null } | null)?.id ?? null
}

async function resolvePlatformEventCompanyId(
  event: Stripe.Event,
  svc: ReturnType<typeof requireServiceClient>,
  stripe: Stripe,
): Promise<string | null> {
  const object = event.data.object as {
    id?: string
    metadata?: Record<string, string> | null
    subscription?: string | { id?: string } | null
    subscription_details?: {
      metadata?: Record<string, string> | null
    } | null
    customer?: string | { id?: string } | null
    parent?: {
      type?: string
      subscription_details?: {
        subscription?: string | { id?: string } | null
        metadata?: Record<string, string> | null
      } | null
    } | null
  }

  const metadataCompanyId =
    object.metadata?.companyId ?? object.metadata?.company_id
  if (metadataCompanyId) return metadataCompanyId

  // Event-ordering race (critical): Stripe does not guarantee delivery order,
  // and for a brand-new customer invoice.paid frequently arrives BEFORE
  // checkout.session.completed. At that point companies.stripe_subscription_id
  // / stripe_customer_id are not written yet AND invoice.metadata is empty
  // (invoices don't carry the Checkout session's metadata). But Checkout sets
  // subscription_data.metadata.companyId, and Stripe exposes THAT
  // subscription-level metadata on the invoice — under
  // parent.subscription_details.metadata in the 2025+ API shape, or the
  // legacy top-level subscription_details.metadata on older API versions.
  // Check both before falling back to the DB row lookups below.
  const parentSubscriptionDetails =
    object.parent?.type === 'subscription_details'
      ? object.parent.subscription_details
      : null
  const parentMetadataCompanyId =
    parentSubscriptionDetails?.metadata?.companyId
  if (parentMetadataCompanyId) return parentMetadataCompanyId

  const legacyMetadataCompanyId = object.subscription_details?.metadata?.companyId
  if (legacyMetadataCompanyId) return legacyMetadataCompanyId

  let subscriptionId: string | null = null
  if (
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    subscriptionId = object.id ?? null
  } else if (typeof object.subscription === 'string') {
    subscriptionId = object.subscription
  } else if (object.subscription?.id) {
    subscriptionId = object.subscription.id
  } else {
    const parentSubscription = parentSubscriptionDetails?.subscription
    subscriptionId =
      typeof parentSubscription === 'string'
        ? parentSubscription
        : parentSubscription?.id ?? null
  }

  if (subscriptionId) {
    const companyId = await readMappedCompanyId(
      svc,
      'stripe_subscription_id',
      subscriptionId,
    )
    if (companyId) return companyId
  }

  const customerId =
    typeof object.customer === 'string'
      ? object.customer
      : object.customer?.id ?? null
  if (customerId) {
    const companyId = await readMappedCompanyId(svc, 'stripe_customer_id', customerId)
    if (companyId) return companyId
  }

  // Last resort: neither metadata path nor the DB rows resolved a company
  // (the checkout.session.completed write hasn't landed yet). Retrieve the
  // subscription directly from Stripe and read its metadata — the same
  // subscription_data.metadata.companyId Checkout set at creation time, just
  // fetched live instead of relying on it being embedded in this event's payload.
  if (subscriptionId) {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId)
    return subscription.metadata?.companyId ?? null
  }

  return null
}

function requiresCompanyResolution(event: Stripe.Event): boolean {
  if (event.account) {
    return connectEventRequiresCompanyResolution(event)
  }

  if (
    event.type === 'checkout.session.completed' ||
    event.type === 'checkout.session.async_payment_succeeded' ||
    event.type === 'invoice.paid' ||
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted' ||
    // STRIPE-REFUND-01 Fix 1 — the credit-clawback write needs a trusted
    // companyId (same resolution path as every other tenant-effect event).
    // charge.dispute.created/closed do NOT need it: they resolve the invoice
    // (and therefore the affiliate commission) via the charge itself, and
    // the ops alert must fire even when no company mapping exists.
    event.type === 'charge.refunded'
  ) {
    return true
  }

  if (event.type === 'payment_intent.succeeded') {
    const paymentIntent = event.data.object as Stripe.PaymentIntent
    return paymentIntent.metadata?.type === 'auto_topup' || paymentIntent.metadata?.type === 'direct_topup'
  }

  return false
}

// ------------------------------------------------------------------
// Backfill companies.stripe_customer_id from a top-up / setup-mode Checkout
// session. These sessions can be the FIRST Stripe touchpoint for a company
// that has never subscribed (a free-tier company buying a one-off credit
// pack), so stripe_customer_id may still be null on the row. WHERE
// stripe_customer_id IS NULL (via .is()) — never overwrite an id a
// subscription checkout already wrote.
// ------------------------------------------------------------------
async function persistStripeCustomerId(
  svc: ReturnType<typeof requireServiceClient>,
  companyId: string,
  customerId: string,
): Promise<void> {
  const { error } = await svc
    .from('companies')
    .update({ stripe_customer_id: customerId })
    .eq('id', companyId)
    .is('stripe_customer_id', null)
  if (error) {
    throw new Error(`[Stripe] stripe_customer_id backfill failed: ${error.message}`)
  }
}

type BillingCompany = {
  id: string
  tier?: string | null
  stripe_subscription_id?: string | null
  stripe_customer_id?: string | null
}

function stripeId(value: string | { id: string } | null | undefined): string | null {
  return typeof value === 'string' ? value : value?.id ?? null
}

function canProvisionSubscription(status: Stripe.Subscription.Status): boolean {
  return status === 'active' || status === 'trialing' || status === 'past_due'
}

function verifySubscriptionCustomer(
  company: BillingCompany | null,
  customerId: string | null,
  subscription: Stripe.Subscription,
) {
  if ((company?.stripe_customer_id && company.stripe_customer_id !== customerId) ||
      (subscription.customer && stripeId(subscription.customer) !== customerId)) {
    throw new Error('Stripe customer does not match the subscription and company')
  }
}

async function requireCompatibleSubscriptionMapping(
  companyId: string,
  currentId: string | null | undefined,
  incomingId: string,
) {
  if (!currentId || currentId === incomingId) return
  await notifyOps({
    kind: 'stripe_subscription_conflict',
    title: 'Stripe subscription needs manual reconciliation',
    message: `Company ${companyId} has ${currentId} while processing ${incomingId}.`,
    severity: 'error',
    dedupeKey: `stripe_subscription_conflict:${companyId}:${incomingId}`,
  })
  throw new Error('Another subscription is already assigned to the company')
}

async function updateBoundSubscription(
  svc: ReturnType<typeof requireServiceClient>,
  companyId: string,
  expectedId: string | null | undefined,
  fields: Record<string, unknown>,
) {
  const row = svc.from('companies').update(fields).eq('id', companyId)
  const guarded = expectedId ? row.eq('stripe_subscription_id', expectedId) : row.is('stripe_subscription_id', null)
  const { data, error } = await guarded.select('id').maybeSingle()
  if (error || !data) throw new Error('Could not update current subscription binding')
}

async function finishSubscriptionCheckout(
  svc: ReturnType<typeof requireServiceClient>,
  companyId: string,
  sessionId: string | null,
  operationId: string | undefined,
) {
  if (!operationId) return
  const { error } = await svc.from('billing_operations')
    .update({ status: 'completed', ...(sessionId ? { stripe_object_id: sessionId } : {}), updated_at: new Date().toISOString() })
    .eq('id', operationId).eq('company_id', companyId).eq('kind', 'subscription_checkout').neq('status', 'failed')
  if (error) throw new Error('Could not complete subscription checkout operation')
}

// ------------------------------------------------------------------
// STRIPE-REFUND-01 Fix 1 — read a Charge's underlying PaymentIntent metadata
// (type: 'credit_topup' | 'auto_topup', companyId, credits) so
// charge.refunded can tell a top-up charge apart from a subscription invoice
// charge. `charge.payment_intent` is a full expanded PaymentIntent on most
// webhook payloads (Stripe nests it inline) — only fall back to a live
// retrieve when it comes through as a bare id. Provider read failures retry
// the event rather than misclassifying a refundable credit purchase.
// ------------------------------------------------------------------
/**
 * Top-up charges created BEFORE `payment_intent_data.metadata` was added to
 * create-topup-session carry their metadata only on the Checkout Session, which
 * a refund event never references. Look the session up by PaymentIntent so an
 * older pack can still be clawed back. Never throws — a miss just means "not a
 * top-up", which is the same conclusion the caller would reach anyway.
 */
async function resolveTopupMetadataFromSession(
  paymentIntentId: string,
  stripe: Stripe,
): Promise<Record<string, string> | null> {
  try {
    const sessions = await stripe.checkout.sessions.list({
      payment_intent: paymentIntentId,
      limit: 1,
    })
    return (sessions.data[0]?.metadata as Record<string, string> | undefined) ?? null
  } catch (err) {
    console.warn(
      '[Stripe] resolveTopupMetadataFromSession failed:',
      paymentIntentId,
      err instanceof Error ? err.message : err,
    )
    throw err
  }
}

async function resolveChargePaymentIntentMetadata(
  charge: Stripe.Charge,
  stripe: Stripe,
): Promise<Record<string, string> | null> {
  const pi = charge.payment_intent
  if (!pi) return null
  if (typeof pi !== 'string') {
    const inline = (pi.metadata as Record<string, string> | undefined) ?? null
    if (inline?.type) return inline
    return resolveTopupMetadataFromSession(pi.id, stripe)
  }
  try {
    const retrieved = await stripe.paymentIntents.retrieve(pi)
    const meta = (retrieved.metadata as Record<string, string> | undefined) ?? null
    if (meta?.type) return meta
    return resolveTopupMetadataFromSession(pi, stripe)
  } catch {
    throw new Error('Could not resolve refunded payment metadata')
  }
}

// ------------------------------------------------------------------
// TOPUP-02 shared grant logic — a one-time credit top-up (mode:'payment').
// Shared between checkout.session.completed (synchronous card payment) and
// checkout.session.async_payment_succeeded (delayed-payment methods like ACH
// that settle later) so the two event types don't duplicate this logic.
// metadata values are STRINGS — parse credits (Pitfall 5). Idempotent on the
// caller-supplied key (event.id is fine — a session fires exactly ONE of
// these two event types on its way to paid, never both).
// ------------------------------------------------------------------
async function grantTopupCredits(
  session: Stripe.Checkout.Session,
  svc: ReturnType<typeof requireServiceClient>,
  idempotencyKey: string,
): Promise<void> {
  const topupCompanyId = session.metadata?.companyId
  const credits = Number(session.metadata?.credits)

  if (topupCompanyId && typeof session.customer === 'string') {
    await persistStripeCustomerId(svc, topupCompanyId, session.customer)
  }

  if (topupCompanyId && credits > 0) {
    // SEED-055 Phase C: top-up lots expire topupExpiryMonths (default 3) after
    // purchase. A failed config read must retry, not substitute commercial terms.
    const cfg = await getBillingConfig()
    await grantCredits({
      companyId: topupCompanyId,
      credits,
      reason: 'topup',
      source: 'topup',
      expiresAt: topupExpiresAt(cfg?.topupExpiryMonths),
      refId: session.id,
      idempotencyKey,
      throwOnError: true,
    })
    await completeCreditPurchase(topupCompanyId, session.metadata?.operationId)
  }
}

// ------------------------------------------------------------------
// Platform event handler — subscription/billing lifecycle (STRIPE-02)
// (Originally the body of handleStripeEvent; renamed verbatim for the
// Connect branch in plan 70-04.)
// ------------------------------------------------------------------
/**
 * Ads tracking: a paid plan invoice or credit purchase is a `purchase`
 * conversion (dormant until enabled in /admin/integrations). Fire-and-forget,
 * never throws, deduped by the payment object's id, so a Stripe redelivery or a
 * second event for the same payment never counts twice.
 */
function reportPurchase(
  companyId: string | null | undefined,
  paymentRef: string,
  amountCents: number | null | undefined,
  currency: string | null | undefined,
): void {
  if (!companyId || typeof amountCents !== 'number' || amountCents <= 0) return
  void queueMarketingConversion({
    companyId,
    name: 'purchase',
    eventId: `purchase:${paymentRef}`,
    value: amountCents / 100,
    currency: currency ?? 'usd',
  })
}

async function handlePlatformEvent(
  event: Stripe.Event,
  stripe: Stripe,
  svc: ReturnType<typeof requireServiceClient>,
  resolvedCompanyId: string | null,
): Promise<void> {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object as Stripe.Checkout.Session

      // TOPUP-02: one-time credit top-up (mode:'payment'). Handle BEFORE the
      // subscription-mode early-break below, or this arm never runs (Pitfall 3).
      // Shared with checkout.session.async_payment_succeeded via grantTopupCredits
      // (also persists stripe_customer_id — see that helper). Idempotent on event.id.
      if (session.metadata?.type === 'credit_topup' &&
          (session.payment_status === 'paid' || event.type === 'checkout.session.async_payment_succeeded')) {
        await grantTopupCredits(session, svc, `topup:${session.id}`)
        reportPurchase(session.metadata.companyId, `cs:${session.id}`, session.amount_total, session.currency)
        break
      }

      // CREDITUI-07: mode:'setup' session completed — attach the resulting
      // payment method as the customer's default. Must run BEFORE the
      // subscription-mode fall-through below, or this arm is unreachable
      // (Research Pitfall 1).
      if (session.metadata?.type === 'autotopup_setup' && session.setup_intent) {
        // Backfill stripe_customer_id BEFORE the attach logic — a company
        // setting up auto-top-up may never have subscribed, so this can be
        // the first write of its Stripe customer id.
        const setupCompanyId = session.metadata.companyId
        if (setupCompanyId && typeof session.customer === 'string') {
          await persistStripeCustomerId(svc, setupCompanyId, session.customer)
        }
        const setupIntent = await stripe.setupIntents.retrieve(session.setup_intent as string)
        if (setupIntent.payment_method) {
          await stripe.customers.update(session.customer as string, {
            invoice_settings: { default_payment_method: setupIntent.payment_method as string },
          })
        }
        break
      }

      const companyId = session.metadata?.companyId
      if (!companyId || session.mode !== 'subscription') break

      const newSubId = stripeId(session.subscription)
      const customerId = stripeId(session.customer)
      if (!newSubId || !customerId) throw new Error('Subscription checkout is missing its Stripe binding')

      const subscription = await stripe.subscriptions.retrieve(newSubId)
      if (!canProvisionSubscription(subscription.status)) {
        if (subscription.status === 'canceled' || subscription.status === 'incomplete_expired') {
          await finishSubscriptionCheckout(svc, companyId, session.id, session.metadata?.operationId)
        }
        break
      }

      const { data: existing, error: existingError } = await svc
        .from('companies').select('id, stripe_subscription_id, stripe_customer_id')
        .eq('id', companyId).maybeSingle()
      if (existingError || !existing) throw new Error('Cannot read checkout company')
      const company = existing as BillingCompany
      verifySubscriptionCustomer(company, customerId, subscription)
      await requireCompatibleSubscriptionMapping(companyId, company.stripe_subscription_id, newSubId)

      const plan = subscription.items?.data.find(item => item.metadata?.kind !== SEAT_ITEM_METADATA_KIND)
      const tier = await resolveTierFromPriceId(plan?.price ?? null, stripe) ??
        (session.metadata?.plan === 'business' ? 'business' : 'pro')
      const tierRenewsAt = readPeriodEnd(subscription)
      const subscriptionStatus = subscription.status
      await updateBoundSubscription(svc, companyId, company.stripe_subscription_id, {
        stripe_customer_id: customerId,
        stripe_subscription_id: newSubId,
        tier,
        tier_trial_ends_at: null,
        ...(tierRenewsAt ? { tier_renews_at: tierRenewsAt } : {}),
        stripe_subscription_status: subscriptionStatus,
        stripe_subscription_interval: plan?.price?.recurring?.interval ??
          (session.metadata?.billing_interval === 'year' ? 'year' : 'month'),
        tier_cancelled_at: resolvePendingCancelAt(subscription),
      })

      // Mirror the subscription change into Xphere CRM (fire-and-forget).
      if (companyId) dispatchXphereSync(companyId, 'subscription.updated')

      // Phase 175 (PLAT-01) — a NEW paid subscription is platform revenue,
      // DISTINCT from a customer paying a tenant (tenant_payment_received in
      // connect-webhook.ts's Connect arms). Sibling, fire-and-forget.
      void notifyOps({
        kind: 'subscription_payment_received',
        title: `Subscription payment - tier ${tier}`,
        message: `Company ${companyId} - checkout ${session.id}${
          typeof session.amount_total === 'number' ? ` - $${(session.amount_total / 100).toFixed(2)}` : ''
        }`,
        severity: 'warning',
        dedupeKey: `subscription_payment_received:${event.id}`,
      })

      // Event-ordering race fix: grant the tier's monthly credit lot HERE too,
      // not only in invoice.paid. Both arms call grantMonthlyLot with the same
      // period (derived from the subscription's period end), hence the EXACT
      // SAME key `grant:{companyId}:{periodKey}` - that shared key, not event
      // ordering, is what makes a double grant impossible: whichever event lands
      // first grants, the other is a harmless no-op, and the RPC never expires
      // the lot a same-key replay already granted.
      //
      // Skipped when the subscription retrieve failed (no period end) or the
      // subscription is not actually paid yet (e.g. 'incomplete'): invoice.paid
      // and the daily cron grant it once it is.
      //
      // Known limitation (documented, not fixed here): a mid-period TIER change
      // keeps the lot already granted for this window; the new tier's amount
      // starts with the next window.
      //
      // Delivery failures release the event lease and retry. Both writes are
      // idempotent; a saved subscription alone is not complete fulfillment.
      if (
        tierRenewsAt &&
        (subscriptionStatus === 'active' || subscriptionStatus === 'trialing')
      ) {
        try {
          const cfg = await getBillingConfig()
          const grantResult = await grantMonthlyLot({
            companyId,
            credits: cfg.tiers[tier]?.monthlyCreditGrant ?? 0,
            periodEnd: new Date(tierRenewsAt),
            refId: session.id,
          })
          if (grantResult?.failed) throw new Error('Monthly credit delivery failed')
        } catch (err) {
          console.warn(
            '[Stripe] checkout.session.completed: monthly credit grant failed:',
            err instanceof Error ? err.message : err,
          )
          throw err
        }
      }
      await finishSubscriptionCheckout(svc, companyId, session.id, session.metadata?.operationId)
      break
    }

    case 'invoice.paid': {
      const invoice = event.data.object as Stripe.Invoice & { subscription?: string | null }
      const subId = (invoice.subscription as string | null) ??
        (invoice.parent?.type === 'subscription_details'
          ? (invoice.parent.subscription_details?.subscription as string | null)
          : null)
      if (!subId) break

      const subscription = await stripe.subscriptions.retrieve(subId)
      if (!canProvisionSubscription(subscription.status)) break
      const renewsAt = readPeriodEnd(subscription)

      const { data: bySub, error: bySubError } = await svc.from('companies')
        .select('id, tier, stripe_subscription_id, stripe_customer_id')
        .eq('stripe_subscription_id', subId).maybeSingle()
      if (bySubError) throw new Error('Cannot read subscription company')
      let grantCompany = bySub as BillingCompany | null
      if (grantCompany && resolvedCompanyId && grantCompany.id !== resolvedCompanyId) {
        throw new Error('Invoice subscription belongs to a different company')
      }

      if (!grantCompany && resolvedCompanyId) {
        const { data: byId, error: byIdError } = await svc.from('companies')
          .select('id, tier, stripe_subscription_id, stripe_customer_id')
          .eq('id', resolvedCompanyId).maybeSingle()
        if (byIdError || !byId) throw new Error('Cannot identify the company for a paid subscription invoice')
        grantCompany = byId as BillingCompany
        await requireCompatibleSubscriptionMapping(grantCompany.id, grantCompany.stripe_subscription_id, subId)
        const plan = subscription.items?.data.find(item => item.metadata?.kind !== SEAT_ITEM_METADATA_KIND)
        const paidTier = await resolveTierFromPriceId(plan?.price ?? null, stripe) ??
          (subscription.metadata?.plan === 'pro' || subscription.metadata?.plan === 'business'
            ? subscription.metadata.plan : grantCompany.tier)
        if (paidTier !== 'pro' && paidTier !== 'business') throw new Error('Cannot resolve the paid subscription tier')
        const customerId = stripeId(invoice.customer) ?? stripeId(subscription.customer)
        verifySubscriptionCustomer(grantCompany, customerId, subscription)
        await updateBoundSubscription(svc, grantCompany.id, grantCompany.stripe_subscription_id, {
          ...(customerId ? { stripe_customer_id: customerId } : {}),
          stripe_subscription_id: subId,
          stripe_subscription_status: subscription.status,
          stripe_subscription_interval: plan?.price?.recurring?.interval === 'year' ? 'year' : 'month',
          tier: paidTier,
          tier_trial_ends_at: null,
          tier_cancelled_at: resolvePendingCancelAt(subscription),
          ...(renewsAt ? { tier_renews_at: renewsAt } : {}),
        })
        grantCompany.tier = paidTier
      } else if (grantCompany && renewsAt) {
        verifySubscriptionCustomer(grantCompany, stripeId(invoice.customer) ?? stripeId(subscription.customer), subscription)
        await updateBoundSubscription(svc, grantCompany.id, subId, { tier_renews_at: renewsAt })
      }

      // Phase 175 (PLAT-01) — subscription renewal payment received; platform
      // revenue event, unconditional on the credit-grant lookup below.
      void notifyOps({
        kind: 'subscription_payment_received',
        title: 'Subscription payment received',
        message: `subscription ${subId} - invoice ${invoice.id}${
          typeof invoice.amount_paid === 'number' ? ` - $${(invoice.amount_paid / 100).toFixed(2)}` : ''
        }`,
        severity: 'warning',
        dedupeKey: `subscription_payment_received:${event.id}`,
      })

      // SEED-055 Phase C: grant the tier's MONTHLY lot for the current window.
      // Only the two billing reasons that start a paid period grant:
      //   - 'subscription_create' (first invoice) and 'subscription_cycle'
      //     (every renewal).
      // 'subscription_update' (proration after a plan change), manual and
      // threshold invoices do NOT grant - they are not a new paid month.
      // The window comes from the subscription's period end: monthly sub -> the
      // billing period; annual sub -> the first monthly anniversary (months 2-12
      // come from the daily monthly-credit-grant cron). Keyed
      // `grant:{companyId}:{periodKey}`, shared with the checkout arm and the
      // cron, so a redelivered webhook never double-grants nor expires the lot
      // it already granted.
      // A failed credit delivery keeps this event retryable, even after
      // the subscription mapping and renewal timestamp were persisted.
      if (
        grantCompany?.id &&
        renewsAt &&
        subscription.status !== 'past_due' && subscription.status !== 'unpaid' && subscription.status !== 'canceled' &&
        (invoice.billing_reason === 'subscription_create' ||
          invoice.billing_reason === 'subscription_cycle')
      ) {
        try {
          const cfg = await getBillingConfig()
          const tierKey = (grantCompany.tier ?? 'free') as keyof typeof cfg.tiers
          const grant = cfg.tiers[tierKey]?.monthlyCreditGrant ?? 0
          const grantResult = await grantMonthlyLot({
            companyId: grantCompany.id,
            credits: grant, // grantMonthlyLot no-ops on <=0 (free tier = 0)
            periodEnd: new Date(renewsAt),
            refId: invoice.id ?? null,
          })
          if (grantResult?.failed) throw new Error('Monthly credit delivery failed')
        } catch (err) {
          console.warn(
            '[Stripe] invoice.paid: monthly credit grant failed:',
            err instanceof Error ? err.message : err,
          )
          throw err
        }
      }

      // SEED-054: accrue the affiliate commission for this paid invoice.
      //
      // Placed on invoice.paid (NOT checkout.session.completed) for the same
      // reason the credit grant is: this is the event that fires for BOTH the
      // first payment and every renewal, so a recurring commission needs no
      // second call site. Deduped on `commission:{invoiceId}`, so the redelivery
      // this handler's dedup-row-clear can cause accrues exactly once.
      //
      // accrueCommissionForInvoice never throws — a commission failure must not
      // trigger a 500 that makes Stripe retry the tier update and credit grant.
      if (grantCompany?.id && typeof invoice.amount_paid === 'number') {
        await accrueCommissionForInvoice({
          companyId: grantCompany.id,
          invoiceId: invoice.id ?? subId,
          amountPaidCents: invoice.amount_paid,
          currency: invoice.currency ?? 'usd',
          eventId: event.id,
        })
        reportPurchase(grantCompany.id, `in:${invoice.id ?? subId}`, invoice.amount_paid, invoice.currency)
      }
      if (grantCompany?.id) await finishSubscriptionCheckout(
        svc, grantCompany.id, null, subscription.metadata?.operationId,
      )
      break
    }

    // Pre-launch audit fix (B2): auto-top-up off-session charges (see
    // lib/billing/auto-topup.ts) previously had NO webhook handler at all —
    // the card was charged but credits were never granted, and since the
    // balance stayed below threshold, every subsequent debit re-triggered a
    // new charge. This handler is a durable backstop: chargeAutoTopup() also
    // grants credits synchronously right after the charge succeeds, using the
    // SAME idempotency key (`autotopup:{paymentIntent.id}`) as here, so
    // whichever path runs first grants and the other is a harmless no-op —
    // covers the case where the serverless function crashes after Stripe
    // confirms the charge but before the synchronous grant call completes.
    case 'payment_intent.succeeded': {
      const pi = event.data.object as Stripe.PaymentIntent
      // Credits plan 2026-11-20: 'direct_topup' is the one-click buy
      // (app/api/billing/buy-credits), granted synchronously there with the
      // same `directtopup:{pi}` key - this arm is its backstop.
      if (pi.metadata?.type === 'auto_topup' || pi.metadata?.type === 'direct_topup') {
        const topupCompanyId = pi.metadata.companyId
        const credits = Number(pi.metadata.credits)
        if (topupCompanyId && credits > 0) {
          const cfg = await getBillingConfig()
          const keyPrefix = pi.metadata.type === 'direct_topup' ? 'directtopup' : 'autotopup'
          await grantCredits({
            companyId: topupCompanyId,
            credits,
            reason: 'topup',
            source: 'topup',
            expiresAt: topupExpiresAt(cfg?.topupExpiryMonths),
            refId: pi.id,
            idempotencyKey: `${keyPrefix}:${pi.id}`,
            throwOnError: true,
          })
          await completeCreditPurchase(topupCompanyId, pi.metadata.operationId)
          reportPurchase(topupCompanyId, `pi:${pi.id}`, pi.amount_received, pi.currency)
        }
      }
      break
    }

    case 'invoice.payment_failed': {
      // DO NOT downgrade — Stripe dunning handles retries (RESEARCH Pitfall 4)
      // customer.subscription.deleted fires only after all dunning retries exhausted
      const invoice = event.data.object as Stripe.Invoice
      console.warn('[Stripe] Payment failed for invoice:', invoice.id, '— no tier change applied')
      break
    }

    case 'customer.subscription.updated': {
      // Required for the Customer Portal update flow (create-checkout-session's
      // upgrade path) to reflect in the DB — a plan change made in the portal
      // arrives here, not via checkout.session.completed.
      const { id: subscriptionId } = event.data.object as Stripe.Subscription
      const subscription = await stripe.subscriptions.retrieve(subscriptionId)

      // Map the PLAN item's price id to a tier (null when unknown — leave tier
      // as-is). Same plan-item selection as readPeriodEnd — skip our own
      // metadata-tagged seat item rather than blindly trusting items.data[0].
      const subItems = subscription.items?.data ?? []
      const planItem =
        subItems.find((it) => it.metadata?.kind !== SEAT_ITEM_METADATA_KIND) ?? subItems[0]
      // WP-L extra fix (2): pass the EXPANDED Price object (Stripe always
      // nests the full Price on a subscription item), not just its id — lets
      // resolveTierFromPriceId prefer the metadata.kind tag, which survives
      // an admin price change (old Price archived, new Price id minted) so an
      // existing subscriber still on the archived Price keeps resolving to
      // their real tier instead of silently falling to null forever. `stripe`
      // is passed as a last-resort fallback for the (rare) bare-id case.
      const resolvedTier = await resolveTierFromPriceId(planItem?.price ?? null, stripe)

      // current_period_end lives on the PLAN subscription item in API version
      // 2026-04-22.dahlia, not on the Subscription itself — see readPeriodEnd.
      const renewsAt = readPeriodEnd(subscription)

      // Pending-cancel tracking: newer API versions schedule cancellation via
      // cancel_at (cancel_at_period_end stays false); legacy ones set
      // cancel_at_period_end. See resolvePendingCancelAt.
      const cancelledAt = resolvePendingCancelAt(subscription)

      // Resolve the company BEFORE the update (for the CRM sync id below).
      const { data: c } = await svc
        .from('companies')
        .select('id')
        .eq('stripe_subscription_id', subscription.id)
        .maybeSingle()

      // After a portal-driven plan change the Checkout metadata is stale, so the
      // PLAN item's own recurring interval is the authority here.
      const planItemInterval =
        planItem?.price?.recurring?.interval === 'year'
          ? 'year'
          : planItem?.price?.recurring?.interval === 'month'
            ? 'month'
            : null

      const updatePayload: {
        tier_cancelled_at: string | null
        stripe_subscription_status: string | null
        tier?: string
        tier_renews_at?: string
        stripe_subscription_interval?: string
      } = {
        ...(planItemInterval ? { stripe_subscription_interval: planItemInterval } : {}),
        tier_cancelled_at: cancelledAt,
        // Mirror Stripe's own subscription.status verbatim (active, trialing,
        // past_due, unpaid, ...) — a second, independent lifecycle signal
        // alongside tier (see the migration comment for why).
        stripe_subscription_status: subscription.status ?? null,
        // Never write null over an existing tier_renews_at (Fix 1) — only
        // include the field when the subscription actually carries one.
        ...(renewsAt ? { tier_renews_at: renewsAt } : {}),
      }
      // Only overwrite tier when the price resolved to a known tier.
      if (resolvedTier) updatePayload.tier = resolvedTier

      // This write is the PURPOSE of the event (subscription lifecycle payload)
      // — throw on failure so the route's catch clears the dedup row and
      // returns 500, letting Stripe retry instead of silently losing a portal
      // plan change / status transition.
      const { error } = await svc
        .from('companies')
        .update(updatePayload)
        .eq('stripe_subscription_id', subscription.id)

      if (error) {
        throw new Error(`[Stripe] customer.subscription.updated update failed: ${error.message}`)
      }

      // SEED-055 Phase C: a subscription that is canceled or unpaid no longer
      // entitles the company to its monthly credits - expire the live monthly
      // lot now. 'past_due' keeps the lot (Stripe dunning is still retrying).
      // Best-effort and idempotent: closeMonthlyLots never throws, and a replay
      // finds nothing live.
      if (c?.id && (subscription.status === 'canceled' || subscription.status === 'unpaid')) {
        await closeMonthlyLots(c.id, subscription.id)
      }

      // Mirror the change into Xphere CRM (fire-and-forget). No-op if no row matched.
      if (c?.id) dispatchXphereSync(c.id, 'subscription.updated')
      break
    }

    case 'customer.subscription.deleted': {
      const subscription = event.data.object as Stripe.Subscription

      // Resolve the company BEFORE the update — the update clears
      // stripe_subscription_id, so the lookup must happen first.
      const { data: c } = await svc
        .from('companies')
        .select('id')
        .eq('stripe_subscription_id', subscription.id)
        .maybeSingle()

      const { error } = await svc
        .from('companies')
        .update({
          tier: 'free',
          stripe_subscription_id: null,
          tier_renews_at: null,
          tier_cancelled_at: new Date().toISOString(),
          stripe_subscription_status: 'canceled',
          // No live subscription → no interval (the UI falls back to
          // interval-blind rendering rather than showing a stale one).
          stripe_subscription_interval: null,
        })
        .eq('stripe_subscription_id', subscription.id)

      // This write is the PURPOSE of the event (downgrade to free) — throw on
      // failure so the route's catch clears the dedup row and returns 500,
      // letting Stripe retry instead of silently leaving a canceled customer
      // on a paid tier.
      if (error) {
        throw new Error(`[Stripe] customer.subscription.deleted update failed: ${error.message}`)
      }

      // SEED-055 Phase C: the subscription is gone - expire the live monthly lot
      // in the same handler that set tier='free'. Best-effort (never throws) and
      // idempotent; the already-applied tier update above is never undone.
      if (c?.id) await closeMonthlyLots(c.id, subscription.id)

      // Mirror the churn into Xphere CRM (mapping forces tier='free' → 'Churned').
      if (c?.id) dispatchXphereSync(c.id, 'subscription.updated')
      break
    }

    // STRIPE-REFUND-01 Fix 1 — nothing previously reversed a refund. A
    // refunded charge is either (a) a one-time credit top-up / auto-top-up
    // payment — claw the granted credits back — or (b) a subscription
    // invoice payment — reverse the affiliate commission accrued on it.
    // tier is NEVER touched here: Stripe's own subscription lifecycle events
    // (customer.subscription.updated/deleted) are the sole source of truth
    // for tier changes, refunded or not.
    case 'charge.refunded': {
      const charge = event.data.object as Stripe.Charge

      // requiresCompanyResolution() lists this event type, so the route
      // already returned 200 "Company not resolved" above when
      // resolvedCompanyId is null — this branch only runs with a real id.
      // Guarded defensively anyway (resolvedCompanyId's static type is
      // nullable) rather than assuming the caller's invariant always holds.
      if (!resolvedCompanyId) {
        console.warn('[Stripe] charge.refunded: no resolved company id for charge:', charge.id)
        break
      }

      const piMetadata = await resolveChargePaymentIntentMetadata(charge, stripe)
      const topupType = piMetadata?.type

      if (topupType === 'credit_topup' || topupType === 'auto_topup' || topupType === 'direct_topup') {
        // Claw back the credits IN PROPORTION to what was actually refunded:
        // a $1 refund on a $100 pack must not zero all 10,000 credits. Each
        // charge has an atomic cumulative reversal watermark. Partial, full,
        // duplicate and out-of-order deliveries converge on the same total.
        // The RPC applies only the delta since the last committed watermark.
        // Not clamped at zero: a company that already spent the credits goes
        // negative, which is the honest state; enforcementEnabled decides
        // whether a negative balance blocks usage, as with any other balance.
        const credits = Number(piMetadata?.credits)
        // Newest first per Stripe's list ordering; fall back to the charge's
        // cumulative amount when the refund list is absent (older payloads).
        const chargedCents = charge.amount ?? 0
        const refundedCents = charge.amount_refunded ?? 0
        if (!Number.isSafeInteger(credits) || credits <= 0 || chargedCents <= 0) {
          throw new Error('Invalid top-up charge reversal metadata')
        }
        const target = Math.min(credits, Math.round(credits * refundedCents / chargedCents))
        const refundIds = (charge as Stripe.Charge & { successful_refund_ids?: string[] }).successful_refund_ids ?? []
        const { error } = await svc.rpc('reverse_stripe_credits', {
          p_company_id: resolvedCompanyId, p_charge_id: charge.id, p_target_credits: target,
          ...(refundIds.length ? { p_refund_ids: refundIds } : {}),
        })
        if (error) throw new Error('Could not persist credit refund reversal')
      } else {
        const invoiceId = await resolveChargeInvoiceId(charge, stripe)
        if (invoiceId) {
          // Never throws (see accrual.ts) — a reversal hiccup must not turn a
          // refund event into a 500 that retries a clawback that already
          // landed (or doesn't apply to this charge at all).
          await reverseCommissionForInvoice({ invoiceId, reason: 'refund' })
        } else {
          console.warn('[Stripe] charge.refunded: neither a topup nor tied to an invoice:', charge.id)
        }
      }
      break
    }

    case 'charge.dispute.created': {
      const dispute = event.data.object as Stripe.Dispute
      const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id ?? null

      // The dispute object does not carry the invoice id directly — retrieve
      // the charge to find it. Best-effort: a failed retrieve just means the
      // commission reversal is skipped this delivery; the ops alert below
      // still fires unconditionally (the actionable part of this event).
      let invoiceId: string | null = null
      if (chargeId) {
        try {
          const charge = await stripe.charges.retrieve(chargeId)
          invoiceId = await resolveChargeInvoiceId(charge, stripe)
        } catch (err) {
          console.warn('[Stripe] charge.dispute.created: charges.retrieve failed:', chargeId, err instanceof Error ? err.message : err)
        }
      }
      if (invoiceId) {
        await reverseCommissionForInvoice({ invoiceId, reason: 'dispute' })
      }

      // Best-effort ops alert — a dispute is money already at risk of leaving
      // the platform's Stripe balance; never throws (route stays 200 either
      // way, matching every other notifyOps call site in this file).
      void notifyOps({
        kind: 'payment_disputed',
        title: 'Stripe payment disputed',
        message: `Charge ${chargeId ?? 'unknown'} - dispute ${dispute.id}${
          typeof dispute.amount === 'number' ? ` - $${(dispute.amount / 100).toFixed(2)}` : ''
        }`,
        severity: 'error',
        dedupeKey: `payment_disputed:${event.id}`,
      })
      break
    }

    case 'charge.dispute.closed': {
      // Log only — the resolution (won/lost/warning_closed) is informational;
      // no reconciling write happens here (a lost dispute already reversed
      // the commission on dispute.created, and no separate "payout runner"
      // action depends on the closed status yet).
      const dispute = event.data.object as Stripe.Dispute
      console.warn('[Stripe] charge.dispute.closed:', dispute.id, 'status:', dispute.status)
      break
    }

    // WP-L extra fix (3) — the Stripe Customer no longer exists.
    // companies.stripe_customer_id now points at a dead id: every future
    // ensureStripeCustomer() call would keep handing that dead id to Checkout
    // (500ing) instead of noticing it's gone and provisioning a fresh one, and
    // chargeAutoTopup would keep attempting off-session charges against a
    // customer (and payment method) that no longer exists for up to 24h,
    // logging a misleading "no payment method on file" rather than "no such
    // customer". Clear the mapping so the NEXT billing action re-provisions,
    // and turn off auto-top-up (its saved payment method died with the
    // customer — there's nothing left to charge automatically).
    case 'customer.deleted': {
      const customer = event.data.object as Stripe.Customer | Stripe.DeletedCustomer
      const customerId = customer.id
      if (!customerId) break

      const { data: c } = await svc
        .from('companies')
        .select('id')
        .eq('stripe_customer_id', customerId)
        .maybeSingle()

      if (!c) break // no company mapped to this customer — nothing to clear

      // The generic resolver cannot map a Customer object (it has no
      // `customer` field of its own), so this arm resolves the company itself
      // and therefore must run the demo guard itself too — otherwise a signed
      // event could clear the demo company's Stripe mapping.
      const deletedDenied = await assertCompanyWritable((c as { id: string }).id)
      if (deletedDenied) break

      const { error } = await svc
        .from('companies')
        .update({ stripe_customer_id: null, auto_topup_enabled: false })
        .eq('stripe_customer_id', customerId)

      // This write is the PURPOSE of the event — throw so the route's catch
      // clears the dedup row and returns 500, letting Stripe retry instead of
      // silently leaving a dead stripe_customer_id mapped.
      if (error) {
        throw new Error(`[Stripe] customer.deleted update failed: ${error.message}`)
      }
      console.warn('[Stripe] customer.deleted: cleared stripe_customer_id and disabled auto-topup for company', (c as { id: string }).id)
      break
    }

    default:
      // Unhandled event type — ignore silently (future events won't crash the handler)
      break
  }
}
