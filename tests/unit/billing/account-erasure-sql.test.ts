import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const owner = '00000000-0000-4000-8000-000000000001'
const otherOwner = '00000000-0000-4000-8000-000000000002'
const first = '00000000-0000-4000-8000-000000000003'
const second = '00000000-0000-4000-8000-000000000004'
const other = '00000000-0000-4000-8000-000000000005'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE companies (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      stripe_subscription_id text,
      stripe_subscription_status text
    );
    CREATE TABLE billing_operations (
      company_id uuid REFERENCES companies ON DELETE CASCADE,
      status text NOT NULL
    );
    CREATE FUNCTION erase_company_for_compliance(p_company_id uuid)
      RETURNS void LANGUAGE sql AS $$
        DELETE FROM companies WHERE id = p_company_id;
      $$;
  `)
  await db.exec(readFileSync('supabase/migrations/20261204121000_guard_billing_account_erasure.sql', 'utf8'))
}, 30_000)

beforeEach(async () => {
  await db.exec('TRUNCATE billing_operations, companies')
  await db.query(
    'INSERT INTO companies (id, user_id) VALUES ($1, $4), ($2, $4), ($3, $5)',
    [first, second, other, owner, otherOwner],
  )
})

afterAll(async () => db?.close())

function erase(companyIds: string[]) {
  return db.query('SELECT erase_owned_companies_after_billing_check($1::uuid, $2::uuid[])', [owner, companyIds])
}

async function remainingCompanies() {
  const { rows } = await db.query<{ id: string }>('SELECT id FROM companies ORDER BY id')
  return rows.map(({ id }) => id)
}

describe('guarded self-service erasure', () => {
  it('keeps every company when even the final owned one has a pending operation', async () => {
    await db.query("INSERT INTO billing_operations VALUES ($1, 'checkout')", [second])
    await expect(erase([first, second])).rejects.toMatchObject({ code: 'P0041' })
    expect(await remainingCompanies()).toEqual([first, second, other])
  })

  it('keeps every company when a live subscription appears during the preflight', async () => {
    await db.query("UPDATE companies SET stripe_subscription_id = 'sub_live', stripe_subscription_status = 'active' WHERE id = $1", [second])
    await expect(erase([first, second])).rejects.toMatchObject({ code: 'P0042' })
    expect(await remainingCompanies()).toEqual([first, second, other])
  })

  it('rejects a changed ownership set and erases only when every owned company was checked', async () => {
    await expect(erase([first])).rejects.toThrow('Account ownership changed')
    await expect(erase([first, second, other])).rejects.toThrow('Account ownership changed')
    await db.query("INSERT INTO billing_operations VALUES ($1, 'completed')", [second])
    await erase([second, first])
    expect(await remainingCompanies()).toEqual([other])
  })

  it('grants execution only to the server role', async () => {
    const { rows } = await db.query(`
      SELECT has_function_privilege('authenticated', 'erase_owned_companies_after_billing_check(uuid, uuid[])', 'EXECUTE') AS authenticated,
        has_function_privilege('anon', 'erase_owned_companies_after_billing_check(uuid, uuid[])', 'EXECUTE') AS anon,
        has_function_privilege('service_role', 'erase_owned_companies_after_billing_check(uuid, uuid[])', 'EXECUTE') AS service_role
    `)
    expect(rows).toEqual([{ authenticated: false, anon: false, service_role: true }])
  })
})
