import { inngest } from '@/lib/inngest/client'
import { requireServiceClient } from '@/lib/supabase/service'
import { getStripeClient } from '@/lib/billing/stripe-client'
import { isLiveStripeEnvironment } from '@/lib/billing/stripe-environment'
import { processVerifiedStripeEvent } from '@/lib/billing/stripe-event-processing'
import { resumeCreditPurchase } from '@/lib/billing/credit-purchase'
import { issueReservedInvoice, type InvoiceReservation } from '@/lib/billing/invoice-reservation'
import type { BillingOperation } from '@/lib/billing/operations'
import { claimBillingOperation, releaseBillingOperation, saveBillingOperation } from '@/lib/billing/operations'
import { recoverSubscriptionCheckout } from '@/lib/billing/subscription-checkout'
import { assertCompanyWritable } from '@/lib/demo/guard'
import { notifyOps } from '@/lib/observability/ops-alert'

/** Bounded recovery from process death or transient storage/provider failures. */
export async function recoverPayments() {
  const db = requireServiceClient()
  const stripe = await getStripeClient()
  const before = new Date(Date.now() - 60_000).toISOString()
  const now = new Date().toISOString()
  const { data: events, error: eventError } = await db.from('processed_stripe_events')
    .select('event_id, stripe_account_id').neq('status', 'completed')
    .lt('updated_at', before).or(`lease_until.is.null,lease_until.lt.${now}`).order('updated_at').limit(20)
  if (eventError) throw new Error('Cannot read Stripe recovery inbox')
  let recovered = 0
  let failures = 0
  for (const row of events ?? []) {
    try {
      // The Event is retrieved from Stripe using our secret key, never from a
      // stored unsigned request. Connected events use their originating account.
      const event = await stripe.events.retrieve(row.event_id, {}, row.stripe_account_id ? { stripeAccount: row.stripe_account_id } : {})
      if ((event.livemode === true) !== isLiveStripeEnvironment() ||
          (event.account ?? null) !== (row.stripe_account_id ?? null)) {
        throw new Error('Stripe recovery returned an event from the wrong scope')
      }
      if (!(await processVerifiedStripeEvent(event, stripe)).ok) failures++
      else recovered++
    } catch {
      failures++
      // Move unavailable provider objects behind the rest of the recovery
      // queue. The predicate also preserves the timestamp of a concurrent claim.
      await db.from('processed_stripe_events').update({ updated_at: now })
        .eq('event_id', row.event_id).neq('status', 'completed').lt('updated_at', before)
        .or(`lease_until.is.null,lease_until.lt.${now}`)
    }
  }
  const { data: subscriptions, error: subscriptionError } = await db.from('billing_operations').select('*')
    .eq('kind', 'subscription_checkout').in('status', ['pending', 'checkout'])
    .lt('updated_at', before).or(`lease_until.is.null,lease_until.lt.${now}`).order('updated_at').limit(20)
  if (subscriptionError) throw new Error('Cannot read pending subscription checkouts')
  for (const row of subscriptions ?? []) {
    if (row.kind !== 'subscription_checkout' || await assertCompanyWritable(row.company_id)) continue
    try {
      const token = await claimBillingOperation(row.id)
      if (!token) continue
      try {
        const session = await recoverSubscriptionCheckout(stripe, row as BillingOperation)
        if (!session) {
          failures++
          continue
        }
        if (session.status === 'expired') {
          await saveBillingOperation(row.id, token, { status: 'failed', stripe_object_id: session.id })
          recovered++
        } else if (row.stripe_object_id !== session.id) {
          await saveBillingOperation(row.id, token, { status: 'checkout', stripe_object_id: session.id })
        }
        if (session.status === 'complete' && session.payment_status !== 'unpaid') {
          // Recovery can fulfill a Checkout whose webhook never arrived. Use
          // the real Stripe event, while invoice.paid remains an independent
          // fulfillment path for delayed methods.
          const since = Math.max(session.created, Math.floor(Date.now() / 1000) - 29 * 86_400)
          let handled = false
          for await (const event of stripe.events.list({
            types: ['checkout.session.completed', 'checkout.session.async_payment_succeeded'],
            created: { gte: since }, limit: 100,
          })) {
            if (event.account || (event.livemode === true) !== isLiveStripeEnvironment() ||
                (event.data.object as { id?: string }).id !== session.id) continue
            handled = (await processVerifiedStripeEvent(event, stripe)).ok
            break
          }
          if (handled) recovered++
          else failures++
        }
      } finally {
        await releaseBillingOperation(row.id, token)
      }
    } catch { failures++ }
  }
  const { data: purchases, error: purchaseError } = await db.from('billing_operations').select('*')
    .eq('kind', 'credit_purchase').in('status', ['pending', 'checkout'])
    .lt('updated_at', before).or(`lease_until.is.null,lease_until.lt.${now}`).order('updated_at').limit(20)
  if (purchaseError) throw new Error('Cannot read pending purchases')
  for (const row of purchases ?? []) {
    if (await assertCompanyWritable(row.company_id)) continue
    try {
      // Recovery never initiates a fresh off-session charge. An unknown create
      // is resolved by its server-set metadata; if absent it remains pending.
      if (!row.stripe_object_id || row.status === 'pending') {
        const customer = row.request?.customerId
        if (typeof customer !== 'string') { failures++; continue }
        // A Checkout response can also be lost after creation. Find it by
        // the immutable server operation id before considering its original PI.
        for await (const session of stripe.checkout.sessions.list({ customer, created: { gte: Math.floor(Date.parse(row.created_at) / 1000) - 60 }, limit: 100 })) {
          if (session.metadata?.operationId === row.id) {
            const { error } = await db.from('billing_operations').update({ stripe_object_id: session.id, status: 'checkout' }).eq('id', row.id).neq('status', 'completed')
            if (error) throw new Error('Cannot persist recovered Checkout')
            row.stripe_object_id = session.id
            row.status = 'checkout'
            break
          }
        }
        if (!row.stripe_object_id) for await (const pi of stripe.paymentIntents.list({ customer, created: { gte: Math.floor(Date.parse(row.created_at) / 1000) - 60 }, limit: 100 })) {
          if (pi.metadata.operationId === row.id) {
            const { error } = await db.from('billing_operations').update({ stripe_object_id: pi.id }).eq('id', row.id).is('stripe_object_id', null)
            if (error) throw new Error('Cannot persist recovered payment')
            row.stripe_object_id = pi.id
            break
          }
        }
      }
      if (!row.stripe_object_id) { failures++; continue }
      if ((await resumeCreditPurchase(stripe, row as BillingOperation, { recoveryOnly: true })).mode === 'charged') recovered++
    } catch { failures++ }
  }
  const { data: drafts, error: draftError } = await db.from('invoices')
    .select('id, company_id, estimate_id, created_at, stripe_account_id, stripe_invoice_id, stripe_issue_request, stripe_send_requested_at')
    .eq('status', 'draft').lt('created_at', before).order('created_at').limit(10)
  if (draftError) throw new Error('Cannot read invoice reservations')
  for (const row of drafts ?? []) {
    if (await assertCompanyWritable(row.company_id)) continue
    try {
      // Issuing a reserved, explicitly authorized invoice is replay-safe. Old
      // unresolved creates use read-only Stripe search rather than new creates.
      await issueReservedInvoice(row as InvoiceReservation)
      recovered++
    } catch { failures++ }
  }
  if (failures) await notifyOps({ kind: 'payment_recovery_pending', severity: 'error',
    title: 'Payments still need recovery', message: `${failures} attempts remain pending; ${recovered} recovered.`,
    dedupeKey: `payment-recovery:${new Date().toISOString().slice(0, 13)}` })
  return { recovered, failures }
}

export const paymentRecoveryJob = inngest.createFunction({
  id: 'payment-recovery', triggers: [{ cron: '*/5 * * * *' }],
  concurrency: { limit: 1 }, retries: 3,
}, async ({ step }) => step.run('recover-authorized-payments', recoverPayments))
