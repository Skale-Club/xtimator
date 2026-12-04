// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const companyId = '11111111-1111-4111-8111-111111111111'
const estimateId = '22222222-2222-4222-8222-222222222222'
const changeOrderId = '33333333-3333-4333-8333-333333333333'

let db: PGlite

async function reserve(kind: 'balance' | 'deposit' | 'change_order', amountCents: number) {
  const row = {
    id: crypto.randomUUID(),
    estimate_id: estimateId,
    company_id: companyId,
    kind,
    change_order_id: kind === 'change_order' ? changeOrderId : null,
    amount_cents: amountCents,
    currency_code: 'USD',
    stripe_account_id: 'acct_test',
    stripe_issue_request: {},
  }
  await db.query('SELECT reserve_connect_invoice($1::jsonb,20000,100000)', [JSON.stringify(row)])
  return row.id
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
    CREATE TABLE companies(id uuid PRIMARY KEY);
    CREATE TABLE company_members(company_id uuid, user_id uuid);
    CREATE TABLE estimates(id uuid PRIMARY KEY, company_id uuid, total numeric,
      currency_code text, is_current boolean, client_response text);
    CREATE TABLE change_orders(id uuid PRIMARY KEY, estimate_id uuid, total numeric, client_response text);
  `)
  for (const file of [
    '20260619000001_phase94_invoices.sql',
    '20261117000002_change_order_invoices.sql',
    '20261121190000_invoice_stripe_account.sql',
  ]) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await db.exec('ALTER TABLE invoices ADD COLUMN stripe_issue_request jsonb')
  await db.exec(readFileSync('supabase/migrations/20261204123000_connect_invoice_delivery.sql', 'utf8'))
  await db.exec(readFileSync('supabase/migrations/20261204126000_connect_payment_receipts.sql', 'utf8'))
}, 60_000)
afterAll(async () => { await db?.close() })

beforeEach(async () => {
  await db.exec(`
    TRUNCATE companies, estimates, change_orders CASCADE;
    INSERT INTO companies(id) VALUES ('${companyId}');
    INSERT INTO estimates VALUES ('${estimateId}', '${companyId}', 1000, 'USD', true, 'accepted');
    INSERT INTO change_orders VALUES ('${changeOrderId}', '${estimateId}', 100, 'accepted');
  `)
})

describe('Connect invoice delivery migration', () => {
  it('counts an uncollectible change order against the balance and permits replacement only after void', async () => {
    const changeOrderInvoiceId = await reserve('change_order', 10000)
    await db.query("UPDATE invoices SET status='uncollectible' WHERE id=$1", [changeOrderInvoiceId])
    await expect(reserve('change_order', 10000)).rejects.toThrow('An invoice already exists')
    await expect(reserve('balance', 90000)).rejects.toThrow('Contract invoicing changed')
    await expect(reserve('balance', 80000)).resolves.toEqual(expect.any(String))
    await db.query("UPDATE invoices SET status='void' WHERE id=$1", [changeOrderInvoiceId])
    await expect(reserve('change_order', 10000)).resolves.toEqual(expect.any(String))
  })

  it('records a payment on a historic uncollectible invoice even if a legacy replacement is already open', async () => {
    const first = await reserve('change_order', 10000)
    await db.query("UPDATE invoices SET status='uncollectible' WHERE id=$1", [first])
    await db.query(`
      INSERT INTO invoices(estimate_id, company_id, kind, change_order_id, status, amount_cents, currency_code)
      VALUES ($1,$2,'change_order',$3,'open',10000,'USD')
    `, [estimateId, companyId, changeOrderId])
    await db.query("UPDATE invoices SET status='paid' WHERE id=$1", [first])
    const { rows } = await db.query('SELECT status FROM invoices WHERE change_order_id=$1 ORDER BY status', [changeOrderId])
    expect(rows).toEqual([{ status: 'open' }, { status: 'paid' }])
    await expect(reserve('change_order', 10000)).rejects.toThrow('An invoice already exists')
  })

  it('keeps the first possible send timestamp across retries and rejects sending a closed reservation', async () => {
    const invoiceId = await reserve('deposit', 20000)
    const firstTime = '2026-01-01T12:00:00.000Z'
    const mark = (date: string) => db.query<{ requested: Date | null }>(
      'SELECT record_connect_invoice_send_request($1,$2,$3) AS requested', [invoiceId, companyId, date],
    )
    expect((await mark(firstTime)).rows[0].requested).toBeNull()
    await db.query("UPDATE invoices SET stripe_invoice_id='in_remote' WHERE id=$1", [invoiceId])
    expect((await mark(firstTime)).rows[0].requested?.toISOString()).toBe(firstTime)
    expect((await mark('2026-01-01T13:00:00.000Z')).rows[0].requested?.toISOString()).toBe(firstTime)
    await db.query("UPDATE invoices SET status='paid' WHERE id=$1", [invoiceId])
    expect((await mark('2026-01-01T14:00:00.000Z')).rows[0].requested).toBeNull()
  })
})


describe('Connect receipt delivery ledger', () => {
  it('keeps the first claim, restricts tenant access and follows company erasure', async () => {
    await db.query(`INSERT INTO connect_payment_receipts(delivery_key,company_id,payload_hash)
      VALUES ('receipt_1',$1,'original')`, [companyId])
    await db.query(`INSERT INTO connect_payment_receipts(delivery_key,company_id,payload_hash)
      VALUES ('receipt_1',$1,'changed') ON CONFLICT DO NOTHING`, [companyId])
    const reading = 'SELECT payload_hash, provider_message_id FROM connect_payment_receipts'
    expect((await db.query(reading)).rows).toEqual([{ payload_hash: 'original', provider_message_id: null }])
    await db.exec('SET ROLE authenticated')
    try {
      await expect(db.query(reading)).rejects.toThrow('permission denied')
    } finally {
      await db.exec('RESET ROLE')
    }
    await db.query('DELETE FROM companies WHERE id=$1', [companyId])
    expect((await db.query(reading)).rows).toEqual([])
  })
})
