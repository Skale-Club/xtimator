// @vitest-environment node
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(new URL('../../supabase/migrations/20261203003000_remove_starter_price_book_stock_photos.sql', import.meta.url), 'utf8')
const original = 'https://images.pexels.com/photos/3768912/pexels-photo-3768912.jpeg?auto=compress&cs=tinysrgb&w=400&h=400&dpr=1'
const name = 'Recurring weekly cleaning (per visit)'

describe('legacy starter photo cleanup', () => {
  it('removes only exact starter matches, respects tenant/folder ownership and is idempotent', async () => {
    const db = new PGlite()
    try {
      await db.exec(`
        CREATE TABLE price_book_folders (id text PRIMARY KEY, company_id text, name text);
        CREATE TABLE company_price_book (id text PRIMARY KEY, company_id text, folder_id text, name text, image_url text, image_position jsonb);
        INSERT INTO price_book_folders VALUES ('cleaning', 'company-a', 'Standard / Regular Cleaning'), ('custom', 'company-a', 'My custom services'), ('other', 'company-b', 'Standard / Regular Cleaning');
      `)
      const rows = [
        ['legacy', 'company-a', 'cleaning', name, original],
        ['upload', 'company-a', 'cleaning', name, '/storage/price-book/my-product.webp'],
        ['different-photo', 'company-a', 'cleaning', name, 'https://images.pexels.com/photos/123/another-photo.jpeg'],
        ['renamed', 'company-a', 'cleaning', 'My own weekly service', original],
        ['moved', 'company-a', 'custom', name, original],
        ['foreign-folder', 'company-a', 'other', name, original],
        ['already-empty', 'company-a', 'cleaning', name, null],
      ]
      for (const row of rows) await db.query('INSERT INTO company_price_book VALUES ($1,$2,$3,$4,$5,\'{"x":50,"y":50}\')', row)
      await db.exec(migration)
      const { rows: after } = await db.query<{ id: string; image_url: string | null; image_position: unknown }>('SELECT id, image_url, image_position FROM company_price_book ORDER BY id')
      expect(after.find(row => row.id === 'legacy')).toEqual({ id: 'legacy', image_url: null, image_position: null })
      for (const [id, , , , url] of rows.filter(row => row[0] !== 'legacy')) {
        expect(after.find(row => row.id === id)).toEqual({ id, image_url: url, image_position: { x: 50, y: 50 } })
      }
      await db.exec(migration)
      expect((await db.query('SELECT id, image_url, image_position FROM company_price_book ORDER BY id')).rows).toEqual(after)
    } finally { await db.close() }
  })
})
