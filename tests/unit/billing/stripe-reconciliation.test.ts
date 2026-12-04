import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reconcileStripe } from '@/lib/billing/stripe-reconciliation'

const mocks = vi.hoisted(() => ({ notify: vi.fn() }))
vi.mock('@/lib/observability/ops-alert', () => ({ notifyOps: mocks.notify }))

const now = new Date('2026-12-04T12:00:00Z')
const until = Math.floor(now.getTime() / 1000) - 300
const recent = {
  id: 'evt_checkout',
  livemode: false,
  type: 'checkout.session.completed',
  data: { object: { id: 'cs_paid', payment_status: 'paid', metadata: {
    type: 'credit_topup', companyId: 'company-1', credits: '900',
  } } },
}

function fixture(options: { ledger?: number; providerError?: boolean; event?: typeof recent } = {}) {
  const upsert = vi.fn().mockResolvedValue({ error: null })
  const stripe = {
    events: {
      list: vi.fn(async function* () {
        if (options.providerError) throw new Error('Stripe unavailable')
        yield options.event ?? recent
      }),
    },
    subscriptions: { retrieve: vi.fn(async () => ({ id: 'sub_local', status: 'canceled' })) },
  }
  const db = {
    from: (table: string) => {
      const data = table === 'credit_ledger' && options.ledger !== undefined
        ? { delta_credits: options.ledger } : null
      const chain = {
        select: () => chain, eq: () => chain, not: () => chain, order: () => chain,
        maybeSingle: async () => ({ data, error: null }),
        range: async () => ({
          data: [{ id: 'company-1', stripe_subscription_id: 'sub_local', stripe_subscription_status: 'active' }],
          error: null,
        }),
        upsert,
      }
      return chain
    },
  }
  return { db: db as never, stripe: stripe as never, list: stripe.events.list, upsert }
}

beforeEach(() => vi.clearAllMocks())

describe('read-only Stripe provider comparison', () => {
  it('reports an absent inbox event, short credit delivery and a mismatched subscription', async () => {
    const { db, stripe, upsert, list } = fixture({ ledger: 100 })
    await expect(reconcileStripe(db, stripe, false, now)).resolves.toEqual({ scanned: 1, discrepancies: 3 })
    expect(list).toHaveBeenCalledWith(expect.objectContaining({
      created: { gte: until - 7 * 86400, lte: until },
    }))
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      environment: 'test',
      discrepancies: [
        { reference: 'evt_checkout', kind: 'unfulfilled_event', companyId: 'company-1' },
        { reference: 'evt_checkout', kind: 'purchase_credit_mismatch', companyId: 'company-1' },
        { reference: 'sub_local', kind: 'subscription_status_mismatch', companyId: 'company-1' },
      ],
    }))
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'stripe_reconciliation_mismatch' }))
  })

  it('leaves the checkpoint intact when Stripe cannot be queried', async () => {
    const { db, stripe, upsert } = fixture({ providerError: true })
    await expect(reconcileStripe(db, stripe, false, now)).rejects.toThrow('Stripe unavailable')
    expect(upsert).not.toHaveBeenCalled()
  })

  it('rejects a different Stripe environment before comparing records', async () => {
    const { db, stripe, upsert } = fixture({ event: { ...recent, livemode: true } })
    await expect(reconcileStripe(db, stripe, false, now)).rejects.toThrow('wrong environment')
    expect(upsert).not.toHaveBeenCalled()
  })
})
