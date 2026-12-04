import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'
import type { BillingOperation } from '@/lib/billing/operations'

const ops = vi.hoisted(() => ({ reserve: vi.fn(), claim: vi.fn(), save: vi.fn(), release: vi.fn(), canReplay: vi.fn() }))
vi.mock('@/lib/billing/operations', () => ({
  reserveBillingOperation: ops.reserve,
  claimBillingOperation: ops.claim,
  saveBillingOperation: ops.save,
  releaseBillingOperation: ops.release,
  canReplayStripeCreate: ops.canReplay,
}))

import { createSubscriptionCheckout, recoverSubscriptionCheckout } from '@/lib/billing/subscription-checkout'

const frozen: Stripe.Checkout.SessionCreateParams = {
  mode: 'subscription', customer: 'cus_company',
  line_items: [{ price: 'price_month_original', quantity: 1 }],
  metadata: { companyId: 'company', billing_interval: 'month' },
}
const annual: Stripe.Checkout.SessionCreateParams = {
  ...frozen, line_items: [{ price: 'price_annual', quantity: 1 }],
  metadata: { ...frozen.metadata, billing_interval: 'year' },
}
let operation: BillingOperation
const list = vi.fn()
const create = vi.fn()
const retrieve = vi.fn()
const listSessions = vi.fn()
const listLineItems = vi.fn()
const expire = vi.fn()
const stripe = { subscriptions: { list }, checkout: { sessions: { create, retrieve, list: listSessions, listLineItems, expire } } } as unknown as Stripe
const open = {
  id: 'cs_original', status: 'open', url: 'https://checkout.stripe.com/pay/original',
  mode: 'subscription', customer: frozen.customer, amount_total: 2999, currency: 'usd',
}
function priceItems(params: Stripe.Checkout.SessionCreateParams) {
  return { data: [{
    quantity: 1,
    price: { id: params.line_items?.[0]?.price, recurring: { interval: params.metadata?.billing_interval, interval_count: 1 } },
  }] }
}

beforeEach(() => {
  vi.resetAllMocks()
  operation = {
    id: 'operation_original', company_id: 'company', kind: 'subscription_checkout', request_key: 'tagged:first-click',
    request: frozen as Record<string, unknown>, status: 'pending', stripe_object_id: null,
    result: {}, created_at: new Date().toISOString(),
  }
  list.mockImplementation(() => (async function* () {})())
  listSessions.mockImplementation(() => (async function* () {})())
  listLineItems.mockResolvedValue(priceItems(frozen))
  create.mockResolvedValue(open)
  retrieve.mockResolvedValue(open)
  ops.reserve.mockImplementation(async () => operation)
  ops.claim.mockResolvedValue('lease')
  ops.save.mockResolvedValue(undefined)
  ops.release.mockResolvedValue(undefined)
  ops.canReplay.mockReturnValue(true)
})

describe('durable subscription Checkout', () => {
  it('tags both objects and returns a same-price Checkout across devices', async () => {
    expect(await createSubscriptionCheckout(stripe, 'company', frozen)).toBe(open.url)
    expect(create).toHaveBeenCalledWith({
      ...frozen,
      metadata: { ...frozen.metadata, operationId: operation.id },
      subscription_data: { metadata: { companyId: 'company', operationId: operation.id } },
    }, { idempotencyKey: 'subscription-checkout:operation_original' })
    expect(ops.save).toHaveBeenCalledWith('operation_original', 'lease', { stripe_object_id: 'cs_original', status: 'checkout' })
    expect(ops.release).toHaveBeenCalledWith('operation_original', 'lease')
    operation.stripe_object_id = open.id
    expect(await createSubscriptionCheckout(stripe, 'company', frozen)).toBe(open.url)
    expect(create).toHaveBeenCalledOnce()
    expect(expire).not.toHaveBeenCalled()
  })

  it.each([[frozen, annual, 'month'], [annual, frozen, 'year']] as const)(
    'shows the outstanding offer, then verifies its expiry before switching',
    async (first, next, interval) => {
      operation.stripe_object_id = open.id
      operation.request = first as Record<string, unknown>
      listLineItems.mockResolvedValueOnce(priceItems(first)).mockResolvedValueOnce(priceItems(next))
      await expect(createSubscriptionCheckout(stripe, 'company', next, 'stale-confirmation')).rejects.toMatchObject({
        code: 'checkout_conflict',
        outstanding: { interval, amountDue: 2999, currency: 'usd', operationId: operation.id },
      })
      expect(expire).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()

      const replacement = { ...open, id: 'cs_next', url: 'https://checkout.stripe.com/pay/next' }
      const nextOperation = { ...operation, id: 'operation_next', request: next, stripe_object_id: null }
      ops.reserve.mockResolvedValueOnce(operation).mockResolvedValueOnce(nextOperation)
      retrieve.mockResolvedValueOnce(open).mockResolvedValueOnce({ ...open, status: 'expired' }).mockResolvedValueOnce(replacement)
      create.mockResolvedValueOnce(replacement)
      await expect(createSubscriptionCheckout(stripe, 'company', next, operation.id)).resolves.toBe(replacement.url)
      expect(expire).toHaveBeenCalledWith(open.id)
      expect(ops.save).toHaveBeenCalledWith(operation.id, 'lease', { stripe_object_id: open.id, status: 'failed' })
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        line_items: next.line_items,
        metadata: expect.objectContaining({ operationId: nextOperation.id }),
      }), { idempotencyKey: 'subscription-checkout:operation_next' })
      expect(retrieve.mock.invocationCallOrder[1]).toBeLessThan(create.mock.invocationCallOrder[0])
    },
  )

  it('leaves a checkout for fulfillment when its completion wins the expiration race', async () => {
    operation.stripe_object_id = open.id
    expire.mockRejectedValueOnce(new Error('Already completed'))
    retrieve.mockResolvedValueOnce(open).mockResolvedValueOnce({ ...open, status: 'complete' })
    await expect(createSubscriptionCheckout(stripe, 'company', annual, operation.id)).rejects.toMatchObject({
      code: 'checkout_confirming',
    })
    expect(ops.save).not.toHaveBeenCalled()
    expect(ops.reserve).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
  })

  it('withholds a URL when Stripe actual cadence differs from the selected cadence', async () => {
    listLineItems.mockResolvedValueOnce({
      data: [{ quantity: 1, price: { id: frozen.line_items?.[0]?.price, recurring: { interval: 'year', interval_count: 1 } } }],
    })
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toMatchObject({ code: 'checkout_pending' })
    expect(expire).not.toHaveBeenCalled()
  })

  it('recovers a tagged lost response by customer after Stripe idempotency has elapsed', async () => {
    ops.canReplay.mockReturnValue(false)
    const tagged = { ...open, metadata: { operationId: operation.id } }
    listSessions.mockImplementation(() => (async function* () { yield { ...open, metadata: {} }; yield tagged })())
    retrieve.mockResolvedValue(tagged)
    expect(await recoverSubscriptionCheckout(stripe, operation)).toEqual(tagged)
    expect(listSessions).toHaveBeenCalledWith({ customer: frozen.customer, limit: 100 })
    expect(ops.save).not.toHaveBeenCalled()
    expect(await createSubscriptionCheckout(stripe, 'company', frozen)).toBe(open.url)
    expect(ops.save).toHaveBeenCalledWith(operation.id, 'lease', { stripe_object_id: open.id, status: 'checkout' })
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps an ambiguous tagged lookup unresolved', async () => {
    listSessions.mockImplementation(() => (async function* () {
      yield { ...open, metadata: { operationId: operation.id } }
      yield { ...open, id: 'cs_other', metadata: { operationId: operation.id } }
    })())
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toMatchObject({ code: 'checkout_pending' })
    expect(create).not.toHaveBeenCalled()
    expect(expire).not.toHaveBeenCalled()
  })

  it('replays legacy parameters without adding metadata to the original idempotent request', async () => {
    operation.request_key = 'pre-tagging'
    expect(await createSubscriptionCheckout(stripe, 'company', frozen)).toBe(open.url)
    expect(create).toHaveBeenCalledWith(frozen, { idempotencyKey: 'subscription-checkout:operation_original' })
  })

  it('replays the same Stripe key after a lost create response rather than opening a distinct checkout', async () => {
    create.mockRejectedValueOnce(Object.assign(new Error('Response lost'), { type: 'StripeConnectionError' }))
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toThrow('Response lost')
    expect(ops.save).not.toHaveBeenCalled()
    expect(ops.release).toHaveBeenCalledOnce()

    await createSubscriptionCheckout(stripe, 'company', { ...frozen, metadata: { ...frozen.metadata, click: 'retry' } })
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  })

  it.each(['StripeConnectionError', 'resource_missing'])('never creates a replacement after known-session retrieval fails: %s', async (code) => {
    operation.stripe_object_id = 'cs_original'
    retrieve.mockRejectedValueOnce(Object.assign(new Error('Cannot retrieve original'), { code }))
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toThrow('Cannot retrieve original')
    expect(create).not.toHaveBeenCalled()
    expect(ops.release).toHaveBeenCalledWith('operation_original', 'lease')
  })

  it('leaves a complete legacy session for settlement by webhook or job', async () => {
    operation.stripe_object_id = 'cs_original'
    retrieve.mockResolvedValue({ ...open, status: 'complete' })
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toThrow('being confirmed')
    expect(ops.save).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(ops.release).toHaveBeenCalledOnce()
  })

  it.each(['active', 'trialing', 'past_due', 'incomplete', 'unpaid', 'paused'])('rejects a remotely existing %s subscription before reserving another', async (status) => {
    list.mockImplementation(() => (async function* () { yield { id: 'sub_existing', status } })())
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toThrow('subscription already exists')
    expect(ops.reserve).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('allows a company whose old remote subscriptions have ended', async () => {
    list.mockImplementation(() => (async function* () {
      yield { status: 'canceled' }
      yield { status: 'incomplete_expired' }
    })())
    expect(await createSubscriptionCheckout(stripe, 'company', frozen)).toBe(open.url)
  })

  it('refuses to create after the Stripe replay window has elapsed', async () => {
    ops.canReplay.mockReturnValue(false)
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toThrow('needs verification')
    expect(create).not.toHaveBeenCalled()
    expect(ops.release).toHaveBeenCalledOnce()
  })

  it('refuses a busy operation without creating a new payment', async () => {
    ops.claim.mockResolvedValue(null)
    await expect(createSubscriptionCheckout(stripe, 'company', frozen)).rejects.toThrow('being prepared')
    expect(create).not.toHaveBeenCalled()
  })

  it('serializes competing selections while the first Stripe call is in flight', async () => {
    const started = Promise.withResolvers<void>()
    const payment = Promise.withResolvers<typeof open>()
    create.mockImplementationOnce(() => {
      started.resolve()
      return payment.promise
    })
    ops.claim.mockResolvedValueOnce('first-device').mockResolvedValueOnce(null)
    const first = createSubscriptionCheckout(stripe, 'company', frozen)
    await started.promise
    await expect(createSubscriptionCheckout(stripe, 'company', annual)).rejects.toThrow('being prepared')
    payment.resolve(open)
    await expect(first).resolves.toBe(open.url)
    expect(create).toHaveBeenCalledOnce()
    expect(expire).not.toHaveBeenCalled()
  })
})
