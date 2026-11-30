// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

let db: PGlite
const companyA = '10000000-0000-4000-8000-000000000001'
const companyB = '10000000-0000-4000-8000-000000000002'
const demo = '0000de00-0000-0000-0000-000000000001'
const phone = '+15551234567'
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE clients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL,
      phone_normalized text, sms_consent_status text DEFAULT 'unknown', sms_opted_out_at timestamptz,
      sms_consent_method text, sms_consent_recorded_at timestamptz);
    CREATE TABLE demo_config(user_id uuid, company_id uuid);
    CREATE TABLE client_message_events(id uuid DEFAULT gen_random_uuid(), company_id uuid, client_id uuid,
      from_phone text, keyword_type text, raw_body text, twilio_message_sid text, received_at timestamptz DEFAULT now());`)
  await db.exec(readFileSync('supabase/migrations/20261130100000_atomic_sms_consent.sql', 'utf8'))
})
afterAll(async () => db?.close())
beforeEach(async () => { await db.exec('TRUNCATE clients, client_message_events, demo_config') })
const receive = async (keyword: string, sid = 'SM-test', from = phone) =>
  (await db.query<{ result: { duplicate: boolean; matched_clients?: number } }>(
    'SELECT process_twilio_inbound_sms($1,$2,$3,$4,$5) AS result', [sid, from, keyword.toUpperCase(), keyword, demo])).rows[0].result
async function client(company = companyA, status = 'granted') {
  return (await db.query<{ id: string }>(`INSERT INTO clients(company_id,phone_normalized,sms_consent_status)
    VALUES ($1,'5551234567',$2) RETURNING id`, [company, status])).rows[0].id
}

it('atomically revokes consent across companies and audits each matched client', async () => {
  await client(); await client(companyB)
  expect(await receive('stop')).toEqual({ duplicate: false, matched_clients: 2 })
  const rows = (await db.query<{ sms_consent_status: string; stopped: boolean }>('SELECT sms_consent_status,sms_opted_out_at IS NOT NULL AS stopped FROM clients')).rows
  expect(rows).toEqual([{ sms_consent_status: 'revoked', stopped: true }, { sms_consent_status: 'revoked', stopped: true }])
  expect((await db.query('SELECT * FROM client_message_events')).rows).toHaveLength(2)
})
it('never lets a duplicate old STOP overwrite a later START', async () => {
  await client()
  await receive('stop', 'SM-stop'); await receive('start', 'SM-start')
  expect(await receive('stop', 'SM-stop')).toEqual({ duplicate: true })
  expect((await db.query('SELECT sms_consent_status,sms_opted_out_at FROM clients')).rows).toEqual([{ sms_consent_status: 'granted', sms_opted_out_at: null }])
  expect((await db.query('SELECT * FROM client_message_events')).rows).toHaveLength(2)
})
it('does not manufacture granted consent from START on an unknown relationship', async () => {
  await client(companyA, 'unknown'); await receive('start')
  expect((await db.query('SELECT sms_consent_status,sms_consent_method FROM clients')).rows).toEqual([{ sms_consent_status: 'unknown', sms_consent_method: null }])
})
it.each(['help', 'other'])('audits %s without changing consent', async keyword => {
  await client(); await receive(keyword)
  expect((await db.query('SELECT sms_consent_status FROM clients')).rows).toEqual([{ sms_consent_status: 'granted' }])
  expect((await db.query('SELECT keyword_type FROM client_message_events')).rows).toEqual([{ keyword_type: keyword }])
})
it('keeps one unresolved audit event on replay', async () => {
  await receive('stop'); await receive('stop')
  expect((await db.query('SELECT company_id,client_id FROM client_message_events')).rows).toEqual([{ company_id: null, client_id: null }])
})
it('protects both configured and registered demo companies', async () => {
  await client(demo); await client(companyB)
  await db.query('INSERT INTO demo_config(company_id) VALUES ($1)', [companyB])
  expect(await receive('stop')).toEqual({ duplicate: false, matched_clients: 0 })
  expect((await db.query<{ sms_consent_status: string }>('SELECT sms_consent_status FROM clients')).rows.every(row => row.sms_consent_status === 'granted')).toBe(true)
  expect((await db.query('SELECT * FROM client_message_events')).rows).toHaveLength(0)
})
it('rolls back suppression and replay markers when the audit insert fails, then permits recovery', async () => {
  await client(); await client(companyB)
  await db.exec(`CREATE FUNCTION reject_sms_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic write failure'; END $$;
    CREATE TRIGGER reject_sms_test BEFORE INSERT ON client_message_events FOR EACH ROW EXECUTE FUNCTION reject_sms_test();`)
  try { await expect(receive('stop')).rejects.toThrow('Synthetic write failure') }
  finally { await db.exec('DROP TRIGGER reject_sms_test ON client_message_events; DROP FUNCTION reject_sms_test()') }
  expect((await db.query('SELECT * FROM client_message_events')).rows).toHaveLength(0)
  expect((await db.query<{ sms_consent_status: string }>('SELECT sms_consent_status FROM clients')).rows.every(row => row.sms_consent_status === 'granted')).toBe(true)
  expect(await receive('stop')).toEqual({ duplicate: false, matched_clients: 2 })
})
it('exposes execution only to the service role', async () => {
  const sql = `SELECT has_function_privilege($1,'public.process_twilio_inbound_sms(text,text,text,text,uuid)','EXECUTE') AS allowed`
  expect((await db.query(sql, ['anon'])).rows).toEqual([{ allowed: false }])
  expect((await db.query(sql, ['authenticated'])).rows).toEqual([{ allowed: false }])
  expect((await db.query(sql, ['service_role'])).rows).toEqual([{ allowed: true }])
})
