// @vitest-environment node
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { computeEstimateTotals } from '@/lib/estimate/compute-totals'

let db: PGlite
const company = '11111111-1111-4111-8111-111111111111'
const project = '22222222-2222-4222-8222-222222222222'
const estimate = '33333333-3333-4333-8333-333333333333'
const area = '44444444-4444-4444-8444-444444444444'
const service = '55555555-5555-4555-8555-555555555555'

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon;
    CREATE TABLE projects(id uuid PRIMARY KEY, total numeric);
    CREATE TABLE estimates(id uuid PRIMARY KEY, company_id uuid, project_id uuid,
      sent_at timestamptz, client_response text, is_current boolean, updated_at timestamptz DEFAULT now(),
      summary text, notes text, timeline text, payment_terms text, warranty_terms text, discount_type text,
      discount_value numeric, discount_amount numeric, estimate_date date, estimate_number text,
      tax_rate numeric, tax_amount numeric, subtotal numeric, total numeric, deposit_type text,
      deposit_value numeric, balance_due numeric, presentation_settings jsonb);
    CREATE TABLE estimate_sections(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid, estimate_id uuid, title text, sort_order int, subtotal numeric);
    CREATE TABLE estimate_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid, section_id uuid, description text, quantity numeric(10,3), unit text,
      unit_price numeric(12,2), total numeric, sort_order int, price_source text, taxable boolean,
      tax_category text, discount numeric, cost numeric, markup_pct numeric);
    CREATE TABLE estimate_signatures(estimate_id uuid);
    CREATE TABLE whatsapp_estimate_commands(estimate_id uuid, company_id uuid);
    CREATE TABLE company_price_book(id uuid PRIMARY KEY, company_id uuid, folder_id uuid,
      pricing_type text, unit_price numeric(12,2), minimum_price numeric(12,2), price_per_unit numeric(12,2),
      base_price numeric(12,2), area_sizes jsonb, deleted_at timestamptz);
    CREATE TABLE price_book_item_options(item_id uuid, company_id uuid, price numeric(12,2));
    INSERT INTO projects VALUES ('${project}', 0);
    INSERT INTO estimates (id, company_id, project_id, is_current, total)
      VALUES ('${estimate}', '${company}', '${project}', true, 0);
  `)
  for (const file of [
    '20261203180000_estimate_item_minimum_price.sql',
    '20261203180100_adjust_catalog_components.sql',
    '20261203180200_restrict_catalog_adjustment.sql',
  ]) {
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  }
}, 30_000)
afterAll(async () => { await db?.close() })

it('restricts folder adjustments to authenticated users despite legacy default grants', async () => {
  const { rows: [access] } = await db.query(`
    SELECT has_function_privilege('anon', 'public.adjust_price_book_folder(uuid,uuid,numeric)', 'EXECUTE') AS anon,
           has_function_privilege('authenticated', 'public.adjust_price_book_folder(uuid,uuid,numeric)', 'EXECUTE') AS authenticated
  `)
  expect(access).toEqual({ anon: false, authenticated: true })
})

it('preserves the rate and floor through insert, read-back, quantity edit and manual override', async () => {
  const original = {
    id: 'temp-item', quantity: 31, unit: 'sq ft', unit_price: 2, minimum_price: 150 as number | null,
    description: 'Floor cleaning', sort_order: 0, price_source: 'price_book' as string | null,
  }
  async function save(id: string, item: typeof original) {
    const math = computeEstimateTotals([{ title: 'Room', items: [item] }], { taxRate: 0 })
    await db.query('SELECT save_estimate_atomic($1,$2,NULL,$3::jsonb,$4::jsonb)',
      [estimate, company, JSON.stringify({ subtotal: math.subtotal, total: math.grandTotal }),
        JSON.stringify([{ id, title: 'Room', sort_order: 0, subtotal: math.subtotal, items: math.sections[0].items }])])
    const { rows: [row] } = await db.query<{
      id: string; section_id: string; quantity: number; unit_price: number; minimum_price: number | null; total: number
    }>('SELECT id, section_id, quantity::float8, unit_price::float8, minimum_price::float8, total::float8 FROM estimate_items')
    return row
  }
  const first = await save('temp-room', original)
  expect(first).toMatchObject({ unit_price: 2, minimum_price: 150, quantity: 31, total: 150 })
  const second = await save(first.section_id, { ...original, ...first, quantity: 100 })
  expect(second).toMatchObject({ id: first.id, unit_price: 2, minimum_price: 150, total: 200 })
  const third = await save(first.section_id, { ...original, ...first, unit_price: 3, minimum_price: null, price_source: null })
  expect(third).toMatchObject({ id: first.id, unit_price: 3, minimum_price: null, total: 93 })
})

it('adjusts only active catalog entries and their underlying rates, floors, presets and add-ons', async () => {
  await db.exec(`
    INSERT INTO company_price_book (id, company_id, pricing_type, unit_price, minimum_price, price_per_unit, base_price, area_sizes)
      VALUES ('${area}', '${company}', 'area_based', 150, 150, 2, null, '[{"name":"Large","sqft":100,"price":180}]'),
             ('${service}', '${company}', 'base_plus_addons', 100, null, null, 100, null);
    INSERT INTO price_book_item_options VALUES ('${service}', '${company}', 15);
  `)
  const result = await db.query<{ updated: number }>('SELECT adjust_price_book_folder($1,NULL,10) AS updated', [company])
  expect(result.rows[0].updated).toBe(2)
  const areaResult = await db.query(
    'SELECT unit_price::float8, minimum_price::float8, price_per_unit::float8, area_sizes FROM company_price_book WHERE id = $1', [area],
  )
  expect(areaResult.rows[0]).toEqual({
    unit_price: 165, minimum_price: 165, price_per_unit: 2.2,
    area_sizes: [{ name: 'Large', sqft: 100, price: 198 }],
  })
  const addons = await db.query(
    'SELECT b.unit_price::float8, b.base_price::float8, o.price::float8 FROM company_price_book b JOIN price_book_item_options o ON o.item_id = b.id',
  )
  expect(addons.rows[0]).toEqual({ unit_price: 110, base_price: 110, price: 16.5 })
})
