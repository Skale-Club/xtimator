import 'server-only'
import type Stripe from 'stripe'
import type { requireServiceClient } from '@/lib/supabase/service'
import { notifyOps } from '@/lib/observability/ops-alert'

const DAY = 86_400
const OVERLAP = 2 * DAY
const EVENT_TYPES = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'payment_intent.succeeded', 'invoice.paid', 'charge.refunded',
  'refund.created', 'refund.updated', 'refund.failed',
  'customer.subscription.updated', 'customer.subscription.deleted',
]

type Db = ReturnType<typeof requireServiceClient>
type Discrepancy = { reference: string; kind: string; companyId?: string }

export async function reconcileStripe(
  db: Db,
  stripe: Stripe,
  live: boolean,
  now = new Date(),
) {
  const environment = live ? 'live' : 'test'
  const until = Math.floor(now.getTime() / 1000) - 300
  const { data: checkpoint, error } = await db.from('stripe_reconciliation_state')
    .select('scanned_through').eq('environment', environment).maybeSingle()
  if (error) throw new Error('Cannot read Stripe reconciliation checkpoint')
  const previous = checkpoint ? Date.parse(checkpoint.scanned_through) / 1000 : until - 5 * DAY
  if (!Number.isFinite(previous) || previous > until) throw new Error('Invalid Stripe reconciliation checkpoint')
  const earliest = Math.max(until - 29 * DAY, previous - OVERLAP)

  const discrepancies: Discrepancy[] = []
  if (previous < until - 29 * DAY) {
    discrepancies.push({ reference: environment, kind: 'outside_provider_event_retention' })
  }

  let scanned = 0
  for await (const event of stripe.events.list({ types: EVENT_TYPES, created: { gte: earliest, lte: until }, limit: 100 })) {
    if (event.livemode !== live) throw new Error('Stripe reconciliation received an event from the wrong environment')
    const object = event.data.object as {
      metadata?: Stripe.Metadata | null
      parent?: { subscription_details?: { metadata?: Stripe.Metadata | null } | null } | null
    }
    const companyId = object.metadata?.companyId ?? object.parent?.subscription_details?.metadata?.companyId
    const { data: inbox, error: inboxError } = await db.from('processed_stripe_events')
      .select('status').eq('event_id', event.id).maybeSingle()
    if (inboxError) throw new Error('Cannot read Stripe event status for reconciliation')
    if ((companyId || inbox) && inbox?.status !== 'completed') {
      discrepancies.push({ reference: event.id, kind: 'unfulfilled_event', companyId })
    }

    const grantKey = purchasedCreditsKey(event)
    if (companyId && grantKey) {
      const { data: grant, error: ledgerError } = await db.from('credit_ledger')
        .select('delta_credits').eq('company_id', companyId).eq('idempotency_key', grantKey).maybeSingle()
      if (ledgerError) throw new Error('Cannot verify purchased Stripe credits')
      if (grant?.delta_credits !== Number(object.metadata?.credits)) {
        discrepancies.push({ reference: event.id, kind: 'purchase_credit_mismatch', companyId })
      }
    }
    scanned++
  }

  // Compare current mappings independently of event delivery and creation time.
  for (let offset = 0; ; offset += 100) {
    const { data: companies, error: companyError } = await db.from('companies')
      .select('id,stripe_subscription_id,stripe_subscription_status')
      .not('stripe_subscription_id', 'is', null).order('id').range(offset, offset + 99)
    if (companyError) throw new Error('Cannot read subscription bindings for reconciliation')
    for (const company of companies ?? []) {
      const subscription = await stripe.subscriptions.retrieve(company.stripe_subscription_id)
      if (subscription.status !== company.stripe_subscription_status) {
        discrepancies.push({ reference: subscription.id, kind: 'subscription_status_mismatch', companyId: company.id })
      }
    }
    if ((companies?.length ?? 0) < 100) break
  }

  const { error: writeError } = await db.from('stripe_reconciliation_state').upsert({
    environment,
    scanned_through: new Date(until * 1000).toISOString(),
    updated_at: now.toISOString(),
    discrepancies: discrepancies.slice(0, 100),
  })
  if (writeError) throw new Error('Cannot persist Stripe reconciliation report')
  if (discrepancies.length) {
    await notifyOps({
      kind: 'stripe_reconciliation_mismatch',
      severity: 'error',
      title: 'Stripe reconciliation found payment discrepancies',
      message: `${discrepancies.length} discrepancies. First references: ${discrepancies.slice(0, 5).map(row => row.reference).join(', ')}`,
      dedupeKey: `stripe_reconciliation_mismatch:${environment}:${now.toISOString().slice(0, 10)}`,
    })
  }
  return { scanned, discrepancies: discrepancies.length }
}

function purchasedCreditsKey(event: Stripe.Event): string | null {
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object
    if (session.metadata?.type === 'credit_topup' &&
        (session.payment_status === 'paid' || event.type === 'checkout.session.async_payment_succeeded')) {
      return `topup:${session.id}`
    }
  }
  if (event.type === 'payment_intent.succeeded') {
    const payment = event.data.object
    if (payment.metadata.type === 'direct_topup') return `directtopup:${payment.id}`
    if (payment.metadata.type === 'auto_topup') return `autotopup:${payment.id}`
  }
  return null
}
