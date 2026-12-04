import 'server-only'
import type Stripe from 'stripe'
import {
  reserveBillingOperation, claimBillingOperation, saveBillingOperation, releaseBillingOperation,
  canReplayStripeCreate, type BillingOperation,
} from '@/lib/billing/operations'

const TAGGED_REQUEST_PREFIX = 'tagged:'
const VERIFICATION_MESSAGE = 'Your previous checkout needs verification. Please contact support.'
export const CHECKOUT_ALREADY_SUBSCRIBED_MESSAGE = 'A subscription already exists. Refresh Plan and billing to manage it.'

export type OutstandingCheckout = {
  operationId: string
  amountDue: number
  currency: string
  interval: 'month' | 'year'
}

export class SubscriptionCheckoutError extends Error {
  constructor(
    message: string,
    public readonly code: 'checkout_pending' | 'checkout_conflict' | 'subscription_exists' | 'checkout_confirming',
    public readonly outstanding?: OutstandingCheckout,
  ) {
    super(message)
  }
}

function sameOffer(a: Stripe.Checkout.SessionCreateParams, b: Stripe.Checkout.SessionCreateParams): boolean {
  return a.line_items?.[0]?.price === b.line_items?.[0]?.price &&
    a.metadata?.billing_interval === b.metadata?.billing_interval
}

function checkSession(session: Stripe.Checkout.Session, customer: string, operationId: string): Stripe.Checkout.Session {
  const sessionCustomer = typeof session.customer === 'string' ? session.customer : session.customer?.id
  if (session.mode !== 'subscription' || sessionCustomer !== customer ||
      (session.metadata?.operationId && session.metadata.operationId !== operationId)) {
    throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
  }
  return session
}

/** Read Stripe only. A null result leaves the original operation unresolved. */
export async function recoverSubscriptionCheckout(
  stripe: Stripe,
  op: BillingOperation,
): Promise<Stripe.Checkout.Session | null> {
  const customer = op.request.customer
  if (op.kind !== 'subscription_checkout' || typeof customer !== 'string') {
    throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
  }
  if (op.stripe_object_id) {
    return checkSession(await stripe.checkout.sessions.retrieve(op.stripe_object_id), customer, op.id)
  }
  let match: Stripe.Checkout.Session | null = null
  for await (const session of stripe.checkout.sessions.list({ customer, limit: 100 })) {
    if (session.metadata?.operationId !== op.id) continue
    if (match && match.id !== session.id) {
      throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
    }
    match = checkSession(session, customer, op.id)
  }
  // Refresh status after the list. A client can complete Checkout while we page.
  return match ? checkSession(await stripe.checkout.sessions.retrieve(match.id), customer, op.id) : null
}

export function isLiveStripeSubscription(status: Stripe.Subscription.Status): boolean {
  return status !== 'canceled' && status !== 'incomplete_expired'
}

export async function hasLiveStripeSubscription(stripe: Stripe, customer: string): Promise<boolean> {
  for await (const sub of stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
    if (isLiveStripeSubscription(sub.status)) return true
  }
  return false
}

async function assertNoLiveSubscription(stripe: Stripe, customer: string): Promise<void> {
  if (await hasLiveStripeSubscription(stripe, customer)) {
    throw new SubscriptionCheckoutError(
      CHECKOUT_ALREADY_SUBSCRIBED_MESSAGE,
      'subscription_exists',
    )
  }
}

async function readCheckoutPrice(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
) {
  const { data: items } = await stripe.checkout.sessions.listLineItems(session.id, { limit: 2 })
  const price = items[0]?.price
  const interval = price?.recurring?.interval
  if (items.length !== 1 || items[0]?.quantity !== 1 || !price?.id ||
      price.recurring?.interval_count !== 1 || (interval !== 'month' && interval !== 'year')) {
    throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
  }
  return { priceId: price.id, interval }
}

/** Return a hosted URL only when it belongs to the requested Stripe Price and interval. */
export async function createSubscriptionCheckout(
  stripe: Stripe,
  companyId: string,
  params: Stripe.Checkout.SessionCreateParams,
  replaceOperationId?: string,
): Promise<string> {
  const customer = params.customer
  if (typeof customer !== 'string') throw new Error('A billing customer is required')
  await assertNoLiveSubscription(stripe, customer)

  // Two attempts allow one confirmed expiry and the next reservation. Every
  // reservation still uses the company's partial unique index and lease.
  for (let attempt = 0; attempt < 2; attempt++) {
    const op = await reserveBillingOperation(companyId, 'subscription_checkout',
      `${TAGGED_REQUEST_PREFIX}${crypto.randomUUID()}`, params as Record<string, unknown>)
    const original = op.request as Stripe.Checkout.SessionCreateParams
    if (original.customer !== customer) throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
    const token = await claimBillingOperation(op.id)
    if (!token) {
      throw new SubscriptionCheckoutError('Your subscription checkout is being prepared. Please try again.', 'checkout_pending')
    }

    try {
      const matches = sameOffer(original, params)
      let session = await recoverSubscriptionCheckout(stripe, op)
      let sessionPersisted = Boolean(op.stripe_object_id)
      if (!session) {
        // Legacy rows replay their exact original Stripe parameters. Changing
        // the body would invalidate the original idempotency key.
        if (!matches || !canReplayStripeCreate(op.created_at)) {
          throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
        }
        await assertNoLiveSubscription(stripe, customer)
        const metadata = { companyId, operationId: op.id }
        const createParams = op.request_key.startsWith(TAGGED_REQUEST_PREFIX)
          ? {
              ...original,
              metadata: { ...original.metadata, ...metadata },
              subscription_data: {
                ...original.subscription_data,
                metadata: { ...original.subscription_data?.metadata, ...metadata },
              },
            }
          : original
        const created = await stripe.checkout.sessions.create(createParams, {
          idempotencyKey: `subscription-checkout:${op.id}`,
        })
        checkSession(created, customer, op.id)
        await saveBillingOperation(op.id, token, { stripe_object_id: created.id, status: 'checkout' })
        sessionPersisted = true
        // A replay can return the original response, with its original status.
        session = checkSession(await stripe.checkout.sessions.retrieve(created.id), customer, op.id)
      }

      if (session.status === 'open' && !matches) {
        if (replaceOperationId !== op.id) {
          if (!sessionPersisted) {
            await saveBillingOperation(op.id, token, { stripe_object_id: session.id, status: 'checkout' })
          }
          const { interval } = await readCheckoutPrice(stripe, session)
          if (session.amount_total == null || !session.currency) {
            throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
          }
          throw new SubscriptionCheckoutError(
            'You already have an open checkout for another offer.',
            'checkout_conflict',
            { operationId: op.id, amountDue: session.amount_total, currency: session.currency, interval },
          )
        }
        try {
          await stripe.checkout.sessions.expire(session.id)
        } catch {
          // Expiry can lose its response or race a successful purchase. The
          // provider's latest state below decides whether a new operation is safe.
        }
        session = checkSession(await stripe.checkout.sessions.retrieve(session.id), customer, op.id)
      }

      if (session.status === 'expired') {
        await saveBillingOperation(op.id, token, { stripe_object_id: session.id, status: 'failed' })
      } else {
        if (!sessionPersisted) {
          await saveBillingOperation(op.id, token, { stripe_object_id: session.id, status: 'checkout' })
        }
        if (session.status === 'complete') {
          // Leave settlement to the verified webhook or the recovery job.
          throw new SubscriptionCheckoutError(
            'Your subscription is being confirmed. Refresh billing before trying again.',
            'checkout_confirming',
          )
        }
        if (session.status !== 'open' || !matches || !session.url) {
          throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
        }
        const { priceId, interval } = await readCheckoutPrice(stripe, session)
        if (priceId !== params.line_items?.[0]?.price || interval !== params.metadata?.billing_interval) {
          throw new SubscriptionCheckoutError(VERIFICATION_MESSAGE, 'checkout_pending')
        }
        return session.url
      }
    } finally {
      await releaseBillingOperation(op.id, token)
    }
  }

  throw new SubscriptionCheckoutError('The checkout expired. Please try again.', 'checkout_pending')
}
