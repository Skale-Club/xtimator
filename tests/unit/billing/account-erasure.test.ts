import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  companies: vi.fn(), pending: vi.fn(), rpc: vi.fn(), deleteUser: vi.fn(),
  getStripe: vi.fn(), listSubscriptions: vi.fn(), listSessions: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: 'owner' } } }) } }),
}))
vi.mock('@/lib/supabase/service', () => ({
  requireServiceClient: () => ({
    from: (table: string) => table === 'companies'
      ? { select: () => ({ eq: mocks.companies }) }
      : { select: () => ({ in: () => ({ in: () => ({ limit: mocks.pending }) }) }) },
    rpc: mocks.rpc,
    auth: { admin: { deleteUser: mocks.deleteUser } },
  }),
}))
vi.mock('@/lib/demo/guard', () => ({ assertWritable: async () => null }))
vi.mock('@/lib/billing/stripe-client', () => ({ getStripeClient: mocks.getStripe }))

import { deleteAccount } from '@/lib/actions/settings'

const companies = [
  { id: 'primary', stripe_customer_id: null, stripe_subscription_id: null, stripe_subscription_status: null },
  { id: 'other', stripe_customer_id: 'cus_other', stripe_subscription_id: null, stripe_subscription_status: null },
]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.companies.mockResolvedValue({ data: companies })
  mocks.pending.mockResolvedValue({ data: [] })
  mocks.rpc.mockResolvedValue({ error: null })
  mocks.deleteUser.mockResolvedValue({ error: null })
  mocks.getStripe.mockResolvedValue({
    subscriptions: { list: mocks.listSubscriptions },
    checkout: { sessions: { list: mocks.listSessions } },
  })
  mocks.listSubscriptions.mockImplementation(() => (async function* () {})())
  mocks.listSessions.mockImplementation(() => (async function* () {})())
})

describe('account erasure billing guard', () => {
  it('blocks before any Stripe or erasure action when a local purchase is pending', async () => {
    mocks.pending.mockResolvedValueOnce({ data: [{ id: 'operation' }] })
    await expect(deleteAccount()).resolves.toMatchObject({ error: expect.stringContaining('Resolve pending payments') })
    expect(mocks.getStripe).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('blocks for an active Stripe subscription on a second company before webhook mapping', async () => {
    mocks.listSubscriptions.mockImplementationOnce(() => (async function* () { yield { status: 'active' } })())
    await expect(deleteAccount()).resolves.toMatchObject({ error: expect.stringContaining('Cancel your paid plan') })
    expect(mocks.listSubscriptions).toHaveBeenCalledWith({ customer: 'cus_other', status: 'all', limit: 100 })
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('blocks when a historical checkout is still open remotely', async () => {
    mocks.listSessions.mockImplementationOnce(() => (async function* () { yield { mode: 'subscription' } })())
    await expect(deleteAccount()).resolves.toMatchObject({ error: expect.stringContaining('Resolve pending payments') })
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('preserves the identity when a payment reservation races the preflight', async () => {
    mocks.rpc.mockResolvedValueOnce({ error: { code: 'P0041' } })
    await expect(deleteAccount()).resolves.toMatchObject({ error: expect.stringContaining('Resolve pending payments') })
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('checks every owned company before requesting one transactional erasure', async () => {
    await expect(deleteAccount()).resolves.toMatchObject({ success: true })
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('erase_owned_companies_after_billing_check', {
      p_user_id: 'owner', p_checked_company_ids: ['primary', 'other'],
    })
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(mocks.deleteUser.mock.invocationCallOrder[0])
  })
})
