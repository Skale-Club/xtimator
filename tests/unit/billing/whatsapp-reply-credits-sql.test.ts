// @vitest-environment node
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const company = '11111111-1111-4111-8111-111111111111'
const otherCompany = '22222222-2222-4222-8222-222222222222'
const firstHold = '33333333-3333-4333-8333-333333333333'
const secondHold = '44444444-4444-4444-8444-444444444444'
const batch = '55555555-5555-4555-8555-555555555555'
const phone = '+15551234567'
const otherPhone = '+15551234568'

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
    CREATE TABLE public.companies (id uuid PRIMARY KEY, tier text DEFAULT 'free', name text);
    CREATE TABLE public.company_members (company_id uuid, user_id uuid);
    CREATE TABLE public.clients (id uuid PRIMARY KEY);
    CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY);
  `)
  for (const migration of [
    '20260527000001_whatsapp_inbox.sql',
    '20260624000004_phase112_credit_ledger.sql',
    '20260706000002_atomic_credit_ledger_rpc.sql',
    '20261106000001_credit_lots.sql',
    '20261106000002_credit_lots_cycle.sql',
    '20261109200000_messaging_cost_events.sql',
    '20261119210000_credit_ledger_refine_op.sql',
    '20261203201500_whatsapp_provider_receipts.sql',
    '20261203201600_messaging_debit_batch_totals.sql',
    '20261204223000_meter_whatsapp_assistant_replies.sql',
  ]) {
    await db.exec(readFileSync(`supabase/migrations/${migration}`, 'utf8'))
  }
}, 30_000)

afterAll(async () => db?.close())

beforeEach(async () => {
  await db.exec('TRUNCATE companies, whatsapp_provider_receipts CASCADE')
  await db.query('INSERT INTO companies (id) VALUES ($1), ($2)', [company, otherCompany])
})

async function grant(credits: number, companyId = company, source = 'signup') {
  await db.query(`
    SELECT * FROM grant_credit_lot($1, $2, $3, NULL, NULL, 'test', $4, 'grant')
  `, [companyId, source, credits, `grant:${source}`])
}

async function reserve(id: string, options: { companyId?: string; recipient?: string; minimum?: number; signupOnly?: boolean } = {}) {
  const { companyId = company, recipient = phone, minimum = 0, signupOnly = false } = options
  const { rows } = await db.query<{ state: string }>(`
    SELECT reserve_whatsapp_reply_credits($1, $2, $3, 1, $4, $5) AS state
  `, [id, companyId, recipient, minimum, signupOnly])
  return rows[0].state
}

async function begin(id: string) {
  return (await db.query('SELECT * FROM begin_whatsapp_reply_send($1)', [id])).rows
}

async function bind(wamid: string, id = firstHold, recipient = phone) {
  return (await db.query<{ bound: boolean }>(`
    SELECT finish_whatsapp_reply_credit($1, $2, $3) AS bound
  `, [wamid, id, recipient])).rows[0].bound
}

async function receipt(wamid: string, status: 'sent' | 'read' | 'delivered' | 'failed') {
  await db.query(`
    SELECT whatsapp_apply_provider_receipt($1, $2, $3, 'US', 'service', NULL, $4, NULL)
  `, [wamid, status, status === 'delivered' ? new Date().toISOString() : null,
    status === 'delivered' ? JSON.stringify({ default: { service: 0.0034 } }) : null])
}

async function hold(id = firstHold) {
  return (await db.query(`
    SELECT state, wamid, previous_balance, balance_after FROM whatsapp_reply_credit_holds WHERE id = $1
  `, [id])).rows[0]
}

async function debits() {
  return (await db.query(`
    SELECT company_id, delta_credits, balance_after, ref_id, operation_type
    FROM credit_ledger WHERE reason = 'debit' ORDER BY ref_id
  `)).rows
}

describe('WhatsApp assistant reply credits SQL', () => {
  it('reserves one credit idempotently and protects the remaining admission balance', async () => {
    await grant(2)

    expect(await reserve(firstHold, { minimum: 1 })).toBe('held')
    expect(await reserve(firstHold, { minimum: 1 })).toBe('held')
    expect(await reserve(secondHold, { minimum: 1 })).toBe('credits')
    expect(await reserve(secondHold)).toBe('held')
    expect(await debits()).toEqual([])
    expect(await begin(firstHold)).toEqual([{ send_now: true, provider_message_id: null }])
    expect(await begin(firstHold)).toEqual([])
  })

  it('enforces signup-only admission and rejects hold reuse across companies or phone numbers', async () => {
    await grant(2, company, 'topup')
    await grant(1, otherCompany)
    expect(await reserve(firstHold, { signupOnly: true })).toBe('credits')
    expect(await reserve(firstHold)).toBe('held')
    await expect(reserve(firstHold, { companyId: otherCompany })).rejects.toThrow('identity mismatch')
    await expect(reserve(firstHold, { recipient: otherPhone })).rejects.toThrow('identity mismatch')
    expect(await reserve(secondHold, { companyId: otherCompany, signupOnly: true })).toBe('held')

    await begin(firstHold)
    await receipt('wamid.wrong-recipient', 'delivered')
    expect(await bind('wamid.wrong-recipient', firstHold, otherPhone)).toBe(false)
    expect(await hold()).toMatchObject({ state: 'sending', wamid: null })
    expect(await debits()).toEqual([])
  })

  it.each([
    { firstStatus: 'delivered', receiptFirst: true },
    { firstStatus: 'read', receiptFirst: false },
  ] as const)('debits once when $firstStatus arrives (receipt first: $receiptFirst)', async ({ firstStatus, receiptFirst }) => {
    const wamid = 'wamid.delivered'
    await grant(3)
    await reserve(firstHold)
    await begin(firstHold)

    if (receiptFirst) await receipt(wamid, firstStatus)
    expect(await bind(wamid)).toBe(true)
    if (!receiptFirst) {
      await receipt(wamid, 'sent')
      expect(await hold()).toMatchObject({ state: 'accepted', wamid })
      expect(await debits()).toEqual([])
      await receipt(wamid, firstStatus)
    }

    await receipt(wamid, 'delivered')
    await receipt(wamid, 'read')
    await receipt(wamid, 'failed')
    expect(await begin(firstHold)).toEqual([{ send_now: false, provider_message_id: wamid }])
    expect(await hold()).toEqual({ state: 'delivered', wamid, previous_balance: 3, balance_after: 2 })
    expect(await debits()).toEqual([
      { company_id: company, delta_credits: -1, balance_after: 2, ref_id: wamid, operation_type: 'messaging' },
    ])
  })

  it('releases a failed delivery and rejects a later delivery receipt for the same send', async () => {
    const wamid = 'wamid.failed'
    await grant(1)
    await reserve(firstHold)
    await begin(firstHold)
    await bind(wamid)
    expect(await reserve(secondHold)).toBe('credits')

    await receipt(wamid, 'failed')
    await receipt(wamid, 'delivered')
    expect(await hold()).toMatchObject({ state: 'failed', wamid })
    expect(await reserve(secondHold)).toBe('held')
    expect(await debits()).toEqual([])
  })

  it('expires a send awaiting a receipt and releases the balance without charging a late receipt', async () => {
    const wamid = 'wamid.expired'
    await grant(1)
    await reserve(firstHold)
    await begin(firstHold)
    await bind(wamid)
    await receipt(wamid, 'sent')
    await db.query(`UPDATE whatsapp_reply_credit_holds SET expires_at = now() - interval '1 second' WHERE id = $1`, [firstHold])

    await db.exec('SELECT expire_whatsapp_reply_credits()')
    await receipt(wamid, 'delivered')
    expect(await hold()).toMatchObject({ state: 'expired', wamid })
    expect(await reserve(secondHold)).toBe('held')
    expect(await debits()).toEqual([])
    expect((await db.query(`
      SELECT status, cost_usd::float, debited_at FROM messaging_cost_events WHERE provider_message_id = $1
    `, [wamid])).rows).toEqual([{ status: 'delivered', cost_usd: 0.0034, debited_at: null }])
    expect((await db.query('SELECT * FROM pending_messaging_debit_companies()')).rows).toEqual([])
    expect((await db.query('SELECT * FROM claim_messaging_debit_batch($1, $2)', [company, batch])).rows).toEqual([])
  })

  it('excludes managed WhatsApp rows from hourly claims and preserves legacy charges', async () => {
    const wamid = 'wamid.managed'
    await grant(2)
    await reserve(firstHold)
    await begin(firstHold)
    await bind(wamid)
    await receipt(wamid, 'delivered')
    const { rows: costs } = await db.query(`
      SELECT whatsapp_reply_hold_id, cost_usd::float, debited_at IS NOT NULL AS debited
      FROM messaging_cost_events WHERE provider_message_id = $1
    `, [wamid])
    expect(costs).toEqual([{ whatsapp_reply_hold_id: firstHold, cost_usd: 0.0034, debited: true }])
    expect((await db.query('SELECT * FROM pending_messaging_debit_companies()')).rows).toEqual([])
    expect((await db.query('SELECT * FROM claim_messaging_debit_batch($1, $2)', [company, batch])).rows).toEqual([])

    await db.query(`
      INSERT INTO messaging_cost_events (company_id, channel, provider, provider_message_id, purpose, status, cost_usd)
      VALUES ($1, 'whatsapp', 'meta', 'wamid.legacy', 'bot_reply', 'delivered', 0.02),
        ($1, 'sms', 'twilio', 'sms.legacy', 'estimate_delivery', 'sent', 0.03)
    `, [company])
    expect((await db.query('SELECT * FROM pending_messaging_debit_companies()')).rows).toEqual([{ company_id: company }])
    expect((await db.query(`
      SELECT row_count::integer, cost_usd::float FROM claim_messaging_debit_batch($1, $2)
    `, [company, batch])).rows).toEqual([{ row_count: 2, cost_usd: 0.05 }])
    expect(await debits()).toHaveLength(1)
  })
})
