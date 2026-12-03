// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
let db: PGlite
const company = '10000000-0000-4000-8000-000000000001'
const user = '10000000-0000-4000-8000-000000000002'
const leaseA = '10000000-0000-4000-8000-000000000003'
const leaseB = '10000000-0000-4000-8000-000000000004'
const phone = '+15555550100'
beforeAll(async () => {
  db = new PGlite()
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE TABLE public.companies(id uuid PRIMARY KEY); CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);')
  await db.exec(readFileSync('supabase/migrations/20260518000001_admin_audit_log.sql', 'utf8'))
  await db.exec(readFileSync('supabase/migrations/20261123140000_whatsapp_durable_ingress.sql', 'utf8'))
  await db.exec(readFileSync('supabase/migrations/20261203101500_whatsapp_ingress_recovery.sql', 'utf8'))
  await db.exec(readFileSync('supabase/migrations/20261203201700_whatsapp_admin_replay.sql', 'utf8'))
  await db.query('INSERT INTO companies(id) VALUES ($1)', [company])
  await db.query('INSERT INTO auth.users(id) VALUES ($1)', [user])
})
afterAll(async () => db?.close())
beforeEach(async () => db.exec('TRUNCATE whatsapp_ingress_messages, whatsapp_ingress_batches, whatsapp_webhook_inbox, admin_audit_log CASCADE'))
async function addMessage(id: string, old = true, sender: string | null = user) {
  await db.query(`INSERT INTO whatsapp_ingress_messages(id,company_id,owner_phone,sender_user_id,message,received_at)
    VALUES ($1,$2,$3,$4,$5,now()-CASE WHEN $6 THEN interval '10 seconds' ELSE interval '0 seconds' END)`,
    [id, company, phone, sender, JSON.stringify({ id, from: phone.slice(1), type: 'text' }), old])
}
async function claim(lease = leaseA) {
  return (await db.query<{ result: any }>('SELECT claim_whatsapp_ingress_batch($1,$2,$3) AS result', [company, phone, lease])).rows[0].result
}
it('claims a webhook once and recovers the same payload after a worker lease expires', async () => {
  const id = 'a'.repeat(64)
  await db.query('INSERT INTO whatsapp_webhook_inbox(id,payload) VALUES ($1,$2)', [id, JSON.stringify({ entry: [] })])
  const sql = 'SELECT claim_whatsapp_webhook($1,$2) AS result'
  expect((await db.query<{ result: unknown }>(sql, [id, leaseA])).rows[0].result).toEqual({ entry: [] })
  expect((await db.query<{ result: unknown }>(sql, [id, leaseB])).rows[0].result).toBeNull()
  await db.exec("UPDATE whatsapp_webhook_inbox SET lease_until=now()-interval '1 second'")
  expect((await db.query<{ result: unknown }>(sql, [id, leaseB])).rows[0].result).toEqual({ entry: [] })
})
it('groups all messages before debounce and never removes a concurrent later arrival', async () => {
  await addMessage('wamid.audio'); await addMessage('wamid.photo')
  const first = await claim()
  expect(first.entries.map((e: any) => e.message.id)).toEqual(['wamid.audio','wamid.photo'])
  await addMessage('wamid.later')
  expect(await claim(leaseB)).toBeNull()
  expect((await db.query('SELECT id FROM whatsapp_ingress_messages WHERE batch_id IS NULL')).rows).toEqual([{ id: 'wamid.later' }])
  expect((await db.query('SELECT * FROM due_whatsapp_ingress_phones()')).rows).toEqual([])
  await db.query("UPDATE whatsapp_ingress_batches SET state='failed' WHERE id=$1", [first.id])
  expect((await db.query('SELECT * FROM due_whatsapp_ingress_phones()')).rows).toEqual([{ company_id: company, owner_phone: phone }])
  const second = await claim(leaseB)
  expect(second.id).not.toBe(first.id); expect(second.entries[0].message.id).toBe('wamid.later')
})
it('defers batching while the phone is still receiving a burst', async () => {
  await addMessage('old'); await addMessage('new', false)
  expect(await claim()).toBeNull()
  expect((await db.query('SELECT * FROM due_whatsapp_ingress_phones()')).rows).toEqual([])
})
it('recovers the identical batch and planned dispatch route after a crash', async () => {
  await addMessage('wamid.one'); const first = await claim()
  expect(first.route).toBeNull()
  const route = { kind: 'intent', session: { id: 'session-1' } }
  await db.query("UPDATE whatsapp_ingress_batches SET lease_until=now()-interval '1 second', dispatch_route=$1 WHERE id=$2", [JSON.stringify(route), first.id])
  const recovered = await claim(leaseB)
  expect(recovered.id).toBe(first.id); expect(recovered.entries).toEqual(first.entries)
  expect(recovered.route).toEqual(route)
  expect((await db.query<{ attempts: number }>('SELECT attempts FROM whatsapp_ingress_batches')).rows[0].attempts).toBe(2)
})
it('keeps a new sender out of the old sender batch while preserving phone order', async () => {
  await addMessage('wamid.01.phone-only', true, null)
  await addMessage('wamid.02.linked', true, user)
  await addMessage('wamid.03.phone-only', true, null)
  const first = await claim()
  expect(first.senderUserId).toBeNull()
  expect(first.entries.map((entry: any) => entry.message.id)).toEqual(['wamid.01.phone-only'])
  await db.query("UPDATE whatsapp_ingress_batches SET state='revoked' WHERE id=$1", [first.id])
  const second = await claim(leaseB)
  expect(second.senderUserId).toBe(user)
  expect(second.entries.map((entry: any) => entry.message.id)).toEqual(['wamid.02.linked'])
  expect((await db.query('SELECT id FROM whatsapp_ingress_messages WHERE batch_id IS NULL')).rows)
    .toEqual([{ id: 'wamid.03.phone-only' }])
})
it('deduplicates the same provider message and never batches it twice', async () => {
  await addMessage('wamid.one')
  await expect(addMessage('wamid.one')).rejects.toThrow()
  const first = await claim()
  await db.query("UPDATE whatsapp_ingress_batches SET state='complete' WHERE id=$1", [first.id])
  expect(await claim(leaseB)).toBeNull()
})
it('denies direct authenticated access and claim execution', async () => {
  await db.exec('SET ROLE authenticated')
  try {
    await expect(db.query('SELECT * FROM whatsapp_webhook_inbox')).rejects.toThrow('permission denied')
    await expect(db.query('SELECT claim_whatsapp_webhook($1,$2)', ['a'.repeat(64), leaseA])).rejects.toThrow('permission denied')
  } finally { await db.exec('RESET ROLE') }
})

async function replay(kind: 'webhook' | 'batch', id: string, failedAt: string, actor = user) {
  const sql = 'SELECT replay_failed_whatsapp_ingress($1,$2,$3,$4,$5) AS status'
  return (await db.query<{ status: string }>(sql, [kind, id, failedAt, actor, 'operator@example.com'])).rows[0].status
}

it('commits webhook replay and audit together, then ignores a repeated operator request', async () => {
  const id = 'b'.repeat(64)
  const failedAt = new Date(Date.now() - 60_000).toISOString()
  await db.query(`INSERT INTO whatsapp_webhook_inbox(id,payload,state,attempts,completed_at)
    VALUES ($1,'{"entry":[]}','failed',20,$2)`, [id, failedAt])

  await expect(replay('webhook', id, failedAt, leaseA)).rejects.toThrow('foreign key')
  expect((await db.query(`SELECT state FROM whatsapp_webhook_inbox WHERE id=$1`, [id])).rows).toEqual([{ state: 'failed' }])

  expect(await replay('webhook', id, failedAt)).toBe('queued')
  expect(await replay('webhook', id, failedAt)).toBe('already_queued')
  expect((await db.query(`SELECT state, attempts, payload FROM whatsapp_webhook_inbox WHERE id=$1`, [id])).rows)
    .toEqual([{ state: 'pending', attempts: 0, payload: { entry: [] } }])
  expect((await db.query('SELECT action, target_id FROM admin_audit_log')).rows)
    .toEqual([{ action: 'whatsapp.ingress.replay', target_id: id }])
})

it('blocks an occupied phone lane, preserves the route, and rejects a batch outside its dedup window', async () => {
  const route = { kind: 'create' }
  const failedAt = new Date(Date.now() - 60_000).toISOString()
  await addMessage('replay-one')
  const first = await claim()
  await db.query(`UPDATE whatsapp_ingress_batches SET state='failed', completed_at=$1, dispatch_route=$2 WHERE id=$3`,
    [failedAt, JSON.stringify(route), first.id])
  await addMessage('replay-two')
  const second = await claim()
  expect(await replay('batch', first.id, failedAt)).toBe('busy')
  await db.query(`UPDATE whatsapp_ingress_batches SET state='complete' WHERE id=$1`, [second.id])
  await db.query(`UPDATE whatsapp_ingress_batches SET created_at=now()-interval '1 day' WHERE id=$1`, [first.id])
  expect(await replay('batch', first.id, failedAt)).toBe('dedup_expired')
  await db.query(`UPDATE whatsapp_ingress_batches SET created_at=now()-interval '1 hour' WHERE id=$1`, [first.id])
  expect(await replay('batch', first.id, failedAt)).toBe('queued')
  const resumed = await claim(leaseB)
  expect(resumed.id).toBe(first.id)
  expect(resumed.route).toEqual(route)
  expect(resumed.entries).toEqual(first.entries)
})

it('clears batch content atomically and rejects replay after retention', async () => {
  const failedAt = new Date(Date.now() - 8 * 86400_000).toISOString()
  await addMessage('expiring-one')
  const batch = await claim()
  await db.query(`UPDATE whatsapp_ingress_batches SET state='failed', completed_at=$1 WHERE id=$2`, [failedAt, batch.id])
  await db.exec('SELECT clear_whatsapp_terminal_batches()')
  expect((await db.query('SELECT message FROM whatsapp_ingress_messages')).rows).toEqual([{ message: {} }])
  expect(await replay('batch', batch.id, failedAt)).toBe('unavailable')
})
