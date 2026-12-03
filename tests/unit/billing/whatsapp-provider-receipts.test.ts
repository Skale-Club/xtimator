// @vitest-environment node
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './messaging-fake-db'

let postgres: PGlite
let configDb = makeFakeDb()
const receiptWrites = vi.fn()

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => configDb.client,
  requireServiceClient: () => ({ rpc: receiptWrites }),
}))

import { invalidateBillingConfigCache } from '@/lib/billing/billing-config'
import { applyWhatsAppStatus, applyWhatsAppStatuses, getPendingWhatsAppReceipts } from '@/lib/billing/messaging-cost'

beforeAll(async () => {
  postgres = new PGlite()
  await postgres.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid AS 'SELECT NULL::uuid' LANGUAGE SQL;
    CREATE TABLE public.companies (id uuid PRIMARY KEY);
    CREATE TABLE public.clients (id uuid PRIMARY KEY);
    CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY);
    CREATE TABLE public.credit_ledger (operation_type text);
    INSERT INTO public.companies VALUES ('00000000-0000-0000-0000-000000000001');
  `)
  for (const file of [
    '20260527000001_whatsapp_inbox.sql',
    '20261109200000_messaging_cost_events.sql',
    '20261203201500_whatsapp_provider_receipts.sql',
    '20261203201600_messaging_debit_batch_totals.sql',
  ]) {
    await postgres.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  }
  await postgres.exec(`
    INSERT INTO whatsapp_conversations (id, company_id, contact_phone)
    VALUES ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', '+15551234567');
  `)
}, 30_000)

afterAll(async () => postgres?.close())

beforeEach(async () => {
  await postgres.exec('TRUNCATE whatsapp_provider_receipts, whatsapp_messages, messaging_cost_events')
  configDb = makeFakeDb()
  invalidateBillingConfigCache()
  receiptWrites.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
    try {
      const result = name === 'whatsapp_pending_provider_receipts'
        ? await postgres.query('SELECT * FROM whatsapp_pending_provider_receipts($1)', [args.p_limit])
        : await postgres.query('SELECT whatsapp_apply_provider_receipt($1,$2,$3,$4,$5,$6,$7,$8)', [
          args.p_message_id, args.p_status, args.p_delivered_at, args.p_market, args.p_category, args.p_free,
          args.p_rates ? JSON.stringify(args.p_rates) : null, args.p_error_message,
        ])
      return { error: null, data: result.rows }
    } catch (error) {
      return { error }
    }
  })
})

async function addCost(id: string, category: string | null = null) {
  await postgres.query(`
    INSERT INTO messaging_cost_events (channel, provider, provider_message_id, purpose, market, category)
    VALUES ('whatsapp', 'meta', $1, 'bot_reply', 'US', $2)
  `, [id, category])
}

async function addMessage(id: string, direction = 'outbound') {
  await postgres.query(`
    INSERT INTO whatsapp_messages (conversation_id, company_id, direction, wa_message_id, status)
    VALUES ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', $2, $1, 'sent')
  `, [id, direction])
}

async function getCost(id: string) {
  const { rows } = await postgres.query(`
    SELECT status, cost_usd::float, category, market, extract(epoch from delivered_at)::float AS delivered_epoch
    FROM messaging_cost_events WHERE provider_message_id = $1
  `, [id])
  return rows[0]
}

async function getMessage(id: string) {
  const { rows } = await postgres.query('SELECT status, error_message FROM whatsapp_messages WHERE wa_message_id = $1', [id])
  return rows[0]
}

describe('persisting and reconciling Meta receipts', () => {
  it.each(['receipt first', 'cost first', 'inbox first', 'records first'])('settles in either write order (%s)', async (order) => {
    const id = 'wamid.test'
    if (order === 'cost first' || order === 'records first') await addCost(id)
    if (order === 'inbox first' || order === 'records first') await addMessage(id)
    const delivered = {
      id, status: 'delivered', timestamp: '1760000000', recipient_id: '5511999990000',
      pricing: { billable: true, category: 'utility' },
    }
    await applyWhatsAppStatus(delivered, { strict: true })
    if (order === 'receipt first' || order === 'inbox first') await addCost(id)
    if (order === 'receipt first' || order === 'cost first') await addMessage(id)

    await applyWhatsAppStatus({ ...delivered, pricing: { billable: true, category: 'marketing' } }, { strict: true })
    expect(await getCost(id)).toMatchObject({
      status: 'delivered', cost_usd: 0.0068, category: 'utility', market: 'BR', delivered_epoch: 1760000000,
    })
    expect(await getMessage(id)).toMatchObject({ status: 'delivered' })
    const duplicate = await postgres.query('SELECT 1 FROM whatsapp_provider_receipts WHERE provider_message_id = $1', [id])
    expect(duplicate.rows).toHaveLength(1)
  })

  it.each([
    { billable: false },
    { billable: true, type: 'free_customer_service' },
    { billable: true, type: 'free_entry_point' },
  ])('settles Meta free pricing as a known zero (%o)', async (pricing) => {
    await applyWhatsAppStatus({ id: 'wamid.free', status: 'delivered', pricing }, { strict: true })
    await addCost('wamid.free')
    expect(await getCost('wamid.free')).toMatchObject({ status: 'delivered', cost_usd: 0 })
  })

  it('keeps the fallback category and market available when the receipt arrives first', async () => {
    await applyWhatsAppStatus({ id: 'wamid.A', status: 'delivered' }, { strict: true })
    await applyWhatsAppStatus({ id: 'wamid.B', status: 'delivered' }, { strict: true })
    await addCost('wamid.A', 'marketing')
    await addCost('wamid.B')
    expect(await getCost('wamid.A')).toMatchObject({ cost_usd: 0.025, market: 'US', category: 'marketing' })
    expect(await getCost('wamid.B')).toMatchObject({ cost_usd: 0.0034, market: 'US' })
  })

  it('records category on sent without settling and preserves a stored rate override at settlement', async () => {
    configDb = makeFakeDb({
      platform_integrations: [
        { provider: 'billing_config', metadata: { messagingRates: { whatsapp: { US: { utility: 0.01 } } } } },
      ],
    })
    const id = 'wamid.rate'
    await applyWhatsAppStatus({ id, status: 'sent', pricing: { category: 'utility' } }, { strict: true })
    await addCost(id)
    expect(await getCost(id)).toMatchObject({ status: 'sent', category: 'utility', cost_usd: null })
    await applyWhatsAppStatus({ id, status: 'delivered' }, { strict: true })
    expect(await getCost(id)).toMatchObject({ status: 'delivered', category: 'utility', cost_usd: 0.01 })
  })

  it('keeps failed terminal and disallows a late failure from replacing delivered or read', async () => {
    const failure = { id: 'wamid.failed', status: 'failed', errors: [{ title: 'Undeliverable' }] }
    await applyWhatsAppStatus(failure, { strict: true })
    await addCost(failure.id)
    await addMessage(failure.id)
    await applyWhatsAppStatus({ id: failure.id, status: 'delivered' }, { strict: true })
    expect(await getCost(failure.id)).toMatchObject({ status: 'failed', cost_usd: 0 })
    expect(await getMessage(failure.id)).toEqual({ status: 'failed', error_message: 'Undeliverable' })

    const id = 'wamid.read'
    await applyWhatsAppStatus({ id, status: 'read', pricing: { billable: true, category: 'utility' } }, { strict: true })
    await addCost(id)
    await addMessage(id)
    await applyWhatsAppStatus({ id, status: 'delivered' }, { strict: true })
    await applyWhatsAppStatus({ ...failure, id }, { strict: true })
    expect(await getCost(id)).toMatchObject({ status: 'delivered', cost_usd: 0.0034 })
    expect(await getMessage(id)).toEqual({ status: 'read', error_message: null })
  })

  it('does not charge an unpriced read that precedes a free delivered callback', async () => {
    const id = 'wamid.read-first'
    await applyWhatsAppStatus({ id, status: 'read' }, { strict: true })
    await addCost(id)
    await addMessage(id)
    expect(await getMessage(id)).toMatchObject({ status: 'read' })
    expect(await getCost(id)).toMatchObject({ status: 'sent', cost_usd: null })
    await applyWhatsAppStatus({ id, status: 'delivered', pricing: { billable: false } }, { strict: true })
    expect(await getCost(id)).toMatchObject({ status: 'delivered', cost_usd: 0 })
    expect(await getMessage(id)).toMatchObject({ status: 'read' })
  })

  it('does not update inbound rows and redacts overdue references', async () => {
    await addMessage('wamid.inbound', 'inbound')
    await applyWhatsAppStatus({ id: 'wamid.inbound', status: 'read', recipient_id: '15551234567' }, { strict: true })
    await addCost('wamid.unpriced')
    await applyWhatsAppStatus({ id: 'wamid.unpriced', status: 'read' }, { strict: true })
    await postgres.exec("UPDATE whatsapp_provider_receipts SET first_received_at = now() - interval '11 minutes'")
    expect(await getMessage('wamid.inbound')).toMatchObject({ status: 'sent' })
    const pending = await getPendingWhatsAppReceipts()
    expect(pending.map((row) => row.reason)).toEqual(expect.arrayContaining(['missing_send', 'awaiting_pricing']))
    expect(pending).toHaveLength(2)
    expect(pending.every((row) => /^[a-f0-9]{12}$/.test(row.reference))).toBe(true)
    expect(pending.every((row) => !('recipient_id' in row))).toBe(true)
  })

  it('retries failed persistence through the durable webhook and continues independent entries', async () => {
    receiptWrites.mockResolvedValueOnce({ error: { code: 'connection_failure' } })
    await expect(applyWhatsAppStatuses([
      { id: 'wamid.A', status: 'sent' },
      { id: 'wamid.B', status: 'sent' },
    ], { strict: true })).rejects.toThrow('could not be recorded')
    expect(receiptWrites).toHaveBeenCalledTimes(2)
    expect((await postgres.query('SELECT provider_message_id FROM whatsapp_provider_receipts')).rows)
      .toEqual([{ provider_message_id: 'wamid.B' }])
  })

  it('expires retained receipt evidence while preserving settled rows', async () => {
    const id = 'wamid.expire'
    await applyWhatsAppStatus({ id, status: 'delivered' }, { strict: true })
    await addCost(id)
    await postgres.exec("UPDATE whatsapp_provider_receipts SET first_received_at = now() - interval '8 days'")
    await postgres.exec('SELECT whatsapp_expire_provider_receipts()')
    expect((await postgres.query('SELECT 1 FROM whatsapp_provider_receipts')).rows).toHaveLength(0)
    expect(await getCost(id)).toMatchObject({ status: 'delivered' })
  })

  it('restricts receipt access to the service role despite inherited app grants', async () => {
    const { rows } = await postgres.query(`
      SELECT has_table_privilege('anon', 'public.whatsapp_provider_receipts', 'SELECT') AS anon_read,
             has_table_privilege('authenticated', 'public.whatsapp_provider_receipts', 'SELECT') AS auth_read,
             has_table_privilege('service_role', 'public.whatsapp_provider_receipts', 'SELECT') AS service_read,
             has_function_privilege('anon', 'public.whatsapp_pending_provider_receipts(integer)', 'EXECUTE') AS anon_execute,
             has_function_privilege('authenticated', 'public.whatsapp_pending_provider_receipts(integer)', 'EXECUTE') AS auth_execute,
             has_function_privilege('service_role', 'public.whatsapp_pending_provider_receipts(integer)', 'EXECUTE') AS service_execute
    `)
    expect(rows[0]).toEqual({
      anon_read: false, auth_read: false, service_read: true,
      anon_execute: false, auth_execute: false, service_execute: true,
    })
  })

  it('aggregates every claimed cost and recovers the exact total beyond the API page limit', async () => {
    const company = '00000000-0000-0000-0000-000000000001'
    const batch = '00000000-0000-0000-0000-000000000004'
    await postgres.query(`
      INSERT INTO messaging_cost_events
        (company_id, channel, provider, provider_message_id, purpose, status, cost_usd)
      SELECT $1, 'whatsapp', 'meta', 'wamid.cost.' || item, 'bot_reply', 'delivered', 0.003400
      FROM generate_series(1, 1500) AS item
    `, [company])
    const claim = await postgres.query(
      'SELECT company_id, debit_batch_id, cost_usd::float, row_count::integer FROM claim_messaging_debit_batch($1,$2)',
      [company, batch],
    )
    expect(claim.rows).toEqual([{ company_id: company, debit_batch_id: batch, cost_usd: 5.1, row_count: 1500 }])
    expect((await postgres.query('SELECT * FROM pending_messaging_debit_companies()')).rows).toEqual([])
    expect((await postgres.query(
      'SELECT company_id, debit_batch_id, cost_usd::float, row_count::integer FROM pending_messaging_debit_batches()',
    )).rows).toEqual(claim.rows)
    expect((await postgres.query(
      'SELECT * FROM claim_messaging_debit_batch($1,$2)', [company, '00000000-0000-0000-0000-000000000005'],
    )).rows).toEqual([])
  })
})
