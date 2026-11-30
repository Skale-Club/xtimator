import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const DEV_HOST = 'aws-0-us-west-2.pooler.supabase.com'
const DEV_USER = 'postgres.prmqgcrnpuvpzruyzvuv'
const WAIT_MS = 8_000
const COMPANY = '00000000-0000-4000-8000-000000000001'
const PROJECT = '00000000-0000-4000-8000-000000000003'
const OWNER = '00000000-0000-4000-8000-000000000005'
const SMS_COMPANIES = [
  '10000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000003',
  '10000000-0000-4000-8000-000000000004',
]
const SMS_CLIENTS = [
  '20000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000003',
  '20000000-0000-4000-8000-000000000004',
]
const PHONE = '+15551234567'
const MIGRATIONS = [
  '20261130110000_capture_photo_cancellations.sql',
  '20261130100000_atomic_sms_consent.sql',
]

export function developmentConfig(value) {
  try {
    const url = new URL(value)
    const sslModes = url.searchParams.getAll('sslmode')
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== DEV_HOST ||
        url.username !== DEV_USER || url.port !== '5432' || url.pathname !== '/postgres' ||
        !url.password || url.hash || [...url.searchParams.keys()].some((key) => key !== 'sslmode') ||
        sslModes.length > 1 || sslModes.some((mode) => !['require', 'verify-full'].includes(mode))) {
      throw new Error('Invalid target')
    }
    return {
      host: DEV_HOST,
      port: 5432,
      database: 'postgres',
      user: DEV_USER,
      password: decodeURIComponent(url.password),
      ssl: {
        ca: readFileSync(new URL('../../tests/fixtures/supabase-dev-root.crt', import.meta.url), 'utf8'),
        rejectUnauthorized: true,
      },
      connectionTimeoutMillis: 10_000,
      query_timeout: 20_000,
      application_name: 'xtimator-prelaunch-concurrency',
    }
  } catch {
    throw new Error('DEV_DATABASE_URL must target the pinned Supabase development session pooler with TLS')
  }
}

function scratchIdentifier(name) {
  if (!/^qa_prelaunch_[0-9a-f]{24}$/.test(name)) throw new Error('Invalid scratch schema identifier')
  return `"${name}"`
}

export function isolatedMigration(source, schemaName) {
  const schema = scratchIdentifier(schemaName)
  const sql = source
    .replaceAll('public.', `${schema}.`)
    .replaceAll('auth.uid()', `${schema}.uid()`)
    .replace(/^NOTIFY pgrst, 'reload schema';\s*$/m, '')
  if (/\b(?:CREATE|ALTER|DROP|SET)\s+(?:SCHEMA|ROLE|USER|DATABASE|EXTENSION)\b|\b(?:public|auth)\.|\bNOTIFY\b/i.test(sql)) {
    throw new Error('Migration contains SQL outside the scratch schema')
  }
  return sql
}

export function fixtureSql(schemaName) {
  const schema = scratchIdentifier(schemaName)
  const clientValues = SMS_CLIENTS.map((client, index) =>
    `('${client}', '${SMS_COMPANIES[index]}', '${PHONE.slice(-10)}', 'granted')`,
  ).join(', ')
  return `
    CREATE TABLE ${schema}.companies (id uuid PRIMARY KEY);
    CREATE TABLE ${schema}.projects (id uuid PRIMARY KEY, company_id uuid REFERENCES ${schema}.companies(id));
    CREATE TABLE ${schema}.company_members (company_id uuid, user_id uuid);
    CREATE TABLE ${schema}.photos (id uuid PRIMARY KEY, company_id uuid NOT NULL, project_id uuid NOT NULL);
    CREATE FUNCTION ${schema}.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(pg_catalog.current_setting('qa_prelaunch.user_id', true), '')::uuid
    $$;
    CREATE FUNCTION ${schema}.is_demo_user() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE FUNCTION ${schema}.is_demo_company(candidate uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    GRANT USAGE ON SCHEMA ${schema} TO authenticated, service_role;
    GRANT SELECT ON ${schema}.company_members TO authenticated;
    GRANT SELECT, INSERT, DELETE ON ${schema}.photos TO authenticated;
    INSERT INTO ${schema}.companies VALUES ('${COMPANY}');
    INSERT INTO ${schema}.projects VALUES ('${PROJECT}', '${COMPANY}');
    INSERT INTO ${schema}.company_members VALUES ('${COMPANY}', '${OWNER}');

    CREATE TABLE ${schema}.clients (id uuid PRIMARY KEY, company_id uuid NOT NULL,
      phone_normalized text, sms_consent_status text, sms_opted_out_at timestamptz,
      sms_consent_method text, sms_consent_recorded_at timestamptz);
    CREATE TABLE ${schema}.demo_config (user_id uuid, company_id uuid);
    CREATE TABLE ${schema}.client_message_events (id uuid DEFAULT gen_random_uuid(), company_id uuid, client_id uuid,
      from_phone text, keyword_type text, raw_body text, twilio_message_sid text, received_at timestamptz DEFAULT now());
    INSERT INTO ${schema}.clients (id, company_id, phone_normalized, sms_consent_status) VALUES ${clientValues};
    INSERT INTO ${schema}.demo_config (company_id) VALUES ('${SMS_COMPANIES[3]}');
  `
}

async function beginAs(client, role) {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  if (role === 'authenticated') {
    await client.query('SET LOCAL ROLE authenticated')
    await client.query("SELECT pg_catalog.set_config('qa_prelaunch.user_id', $1, true)", [OWNER])
  } else {
    assert.equal(role, 'service_role')
    await client.query('SET LOCAL ROLE service_role')
  }
}

function startQuery(client, sql, values) {
  let settled = false
  const result = client.query(sql, values).then(
    (value) => ({ value }),
    (error) => ({ error }),
  ).finally(() => { settled = true })
  return {
    isSettled: () => settled,
    async finish() {
      const outcome = await result
      if ('error' in outcome) throw outcome.error
      return outcome.value
    },
  }
}

async function expectBlocked(first, firstPid, secondPid, pending, label) {
  await first.query('RESET ROLE')
  const deadline = Date.now() + WAIT_MS
  while (!pending.isSettled() && Date.now() < deadline) {
    const { rows } = await first.query('SELECT pg_catalog.pg_blocking_pids($1) AS blockers', [secondPid])
    if (rows[0].blockers.map(Number).includes(firstPid)) return
    await delay(40)
  }
  if (pending.isSettled()) await pending.finish()
  throw new Error(`Did not observe ${label} waiting on the first session`)
}

async function verifyPhotoRaces(first, second, firstPid, secondPid, schema) {
  const fence = `INSERT INTO ${schema}.capture_photo_cancellations (photo_id, company_id, project_id)
    VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`
  const insertPhoto = `INSERT INTO ${schema}.photos (id, company_id, project_id) VALUES ($1, $2, $3)`
  const readPhoto = `SELECT id FROM ${schema}.photos WHERE id = $1`
  const canceled = { code: '23514', message: 'Capture photo upload was canceled' }

  const cancelFirst = [randomUUID(), COMPANY, PROJECT]
  await beginAs(first, 'authenticated')
  assert.equal((await first.query(fence, cancelFirst)).rowCount, 1)
  await beginAs(second, 'authenticated')
  const waitingUpload = startQuery(second, insertPhoto, cancelFirst)
  await expectBlocked(first, firstPid, secondPid, waitingUpload, 'photo insertion')
  await first.query('COMMIT')
  await assert.rejects(() => waitingUpload.finish(), canceled)
  await second.query('ROLLBACK')
  assert.equal((await first.query(readPhoto, [cancelFirst[0]])).rowCount, 0)
  console.log('PASS photo cancellation commits first, waiting upload is rejected')

  const uploadFirst = [randomUUID(), COMPANY, PROJECT]
  await beginAs(first, 'authenticated')
  assert.equal((await first.query(insertPhoto, uploadFirst)).rowCount, 1)
  await beginAs(second, 'authenticated')
  const waitingFence = startQuery(second, fence, uploadFirst)
  await expectBlocked(first, firstPid, secondPid, waitingFence, 'photo cancellation')
  await first.query('COMMIT')
  assert.equal((await waitingFence.finish()).rowCount, 1)
  await second.query('COMMIT')
  assert.deepEqual((await first.query(readPhoto, [uploadFirst[0]])).rows, [{ id: uploadFirst[0] }])

  await beginAs(first, 'authenticated')
  assert.equal((await first.query(`DELETE FROM ${schema}.photos WHERE id = $1`, [uploadFirst[0]])).rowCount, 1)
  await first.query('COMMIT')
  await beginAs(second, 'authenticated')
  await assert.rejects(() => second.query(insertPhoto, uploadFirst), canceled)
  await second.query('ROLLBACK')
  assert.equal((await first.query(readPhoto, [uploadFirst[0]])).rowCount, 0)
  console.log('PASS photo insert commits first, cancellation permits cleanup and rejects replay')
}

async function verifySmsRaces(first, second, firstPid, secondPid, schema) {
  const receive = `SELECT ${schema}.process_twilio_inbound_sms($1, $2, $3, $4, $5) AS result`
  const sid = () => `SM${randomBytes(16).toString('hex')}`
  const duplicateSid = sid()
  const sms = (messageSid, keyword) => [messageSid, PHONE, keyword.toUpperCase(), keyword, SMS_COMPANIES[2]]
  const stop = sms(duplicateSid, 'stop')
  const handled = [{ result: { duplicate: false, matched_clients: 2 } }]
  const auditRows = async (messageSid) => (await first.query(`
    SELECT company_id, client_id FROM ${schema}.client_message_events WHERE twilio_message_sid = $1 ORDER BY client_id
  `, [messageSid])).rows
  const expectedAudit = SMS_CLIENTS.slice(0, 2).map((client_id, index) => ({ client_id, company_id: SMS_COMPANIES[index] }))
  const states = async () => (await first.query(`
    SELECT sms_consent_status, sms_opted_out_at IS NOT NULL AS stopped FROM ${schema}.clients ORDER BY id
  `)).rows
  const revoked = { sms_consent_status: 'revoked', stopped: true }
  const granted = { sms_consent_status: 'granted', stopped: false }

  await beginAs(first, 'service_role')
  assert.deepEqual((await first.query(receive, stop)).rows, handled)
  await beginAs(second, 'service_role')
  const waitingReplay = startQuery(second, receive, stop)
  await expectBlocked(first, firstPid, secondPid, waitingReplay, 'same-SID replay')
  await first.query('COMMIT')
  assert.deepEqual((await waitingReplay.finish()).rows, [{ result: { duplicate: true } }])
  await second.query('COMMIT')
  assert.deepEqual(await auditRows(duplicateSid), expectedAudit)
  assert.deepEqual(await states(), [revoked, revoked, granted, granted])
  console.log('PASS concurrent Twilio MessageSid fanout occurs once and preserves demo consent')

  const recoverySid = sid()
  // Fail the second audit insert after the first tenant has already been updated.
  await first.query(`ALTER TABLE ${schema}.client_message_events ADD CONSTRAINT reject_test_audit
    CHECK (twilio_message_sid <> '${recoverySid}' OR client_id IS DISTINCT FROM '${SMS_CLIENTS[1]}'::uuid)`)
  await beginAs(second, 'service_role')
  await assert.rejects(() => second.query(receive, sms(recoverySid, 'start')), { code: '23514', constraint: 'reject_test_audit' })
  await second.query('ROLLBACK')
  assert.deepEqual(await auditRows(recoverySid), [])
  assert.deepEqual(await states(), [revoked, revoked, granted, granted])

  await first.query(`ALTER TABLE ${schema}.client_message_events DROP CONSTRAINT reject_test_audit`)
  await beginAs(second, 'service_role')
  assert.deepEqual((await second.query(receive, sms(recoverySid, 'start'))).rows, handled)
  await second.query('COMMIT')
  assert.deepEqual(await auditRows(recoverySid), expectedAudit)
  assert.deepEqual(await states(), [granted, granted, granted, granted])
  console.log('PASS second Twilio audit failure rolls back all writes and the same SID can recover')
}

async function verifyConcurrency() {
  const options = developmentConfig(process.env.DEV_DATABASE_URL)
  const schemaName = `qa_prelaunch_${randomBytes(12).toString('hex')}`
  const schema = scratchIdentifier(schemaName)
  const migrations = MIGRATIONS.map((name) => {
    const source = readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8')
    return isolatedMigration(source, schemaName)
  })
  const first = new pg.Client(options)
  const second = new pg.Client(options)
  const connected = []
  let created = false
  let failure

  try {
    for (const client of [first, second]) {
      await client.connect()
      connected.push(client)
      await client.query("SET statement_timeout = '16s'; SET lock_timeout = '12s'; SET idle_in_transaction_session_timeout = '25s'")
    }
    const backendPid = async (client) => (await client.query('SELECT pg_catalog.pg_backend_pid() AS pid')).rows[0].pid
    const firstPid = await backendPid(first)
    const secondPid = await backendPid(second)
    assert.notEqual(firstPid, secondPid, 'Verification requires two independent PostgreSQL sessions')
    await first.query(`CREATE SCHEMA ${schema}`)
    created = true
    console.log(`Scratch schema ${schemaName}`)
    await first.query(`SET search_path = ${schema}`)
    await first.query(fixtureSql(schemaName))
    for (const sql of migrations) await first.query(sql)

    await verifyPhotoRaces(first, second, firstPid, secondPid, schema)
    await verifySmsRaces(first, second, firstPid, secondPid, schema)
  } catch (error) {
    failure = error
  } finally {
    // Release the first session's locks before waiting for the second session.
    for (const client of connected) await client.query('ROLLBACK').catch(() => {})
    if (created) {
      try {
        await first.query(`DROP SCHEMA ${scratchIdentifier(schemaName)} CASCADE`)
        console.log(`Removed scratch schema ${schemaName}`)
      } catch (error) {
        console.error(`Scratch cleanup failed for ${schemaName}: ${error.message}`)
        failure ??= error
      }
    }
    await Promise.allSettled([first.end(), second.end()])
  }
  if (failure) throw failure
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await verifyConcurrency()
  } catch (error) {
    console.error(`Concurrency verification failed: ${error.message}`)
    process.exitCode = 1
  }
}
