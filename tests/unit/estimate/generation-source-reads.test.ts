import type { SupabaseClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { getPriceBookItems, PRICE_BOOK_PAGE_SIZE } from '@/lib/queries/price-book'
import { getProjectPhotos } from '@/lib/queries/photo'
import { getProjectRecordings } from '@/lib/queries/recording'

const failure = { data: null, error: { message: 'Read unavailable' } }

it('keeps workspace empty states and rejects incomplete generation context', async () => {
  const query = {
    select: () => query, eq: () => query, order: () => query,
    then: (resolve: (result: typeof failure) => void) => resolve(failure),
  }
  const db = { from: () => query } as unknown as SupabaseClient
  for (const read of [getProjectPhotos, getProjectRecordings]) {
    await expect(read(db, 'project')).resolves.toEqual([])
    await expect(read(db, 'project', 'company')).rejects.toThrow('Could not read estimate')
  }
})

it('rejects a failed second catalog page before pricing an estimate', async () => {
  const range = vi.fn()
    .mockResolvedValueOnce({ data: Array.from({ length: PRICE_BOOK_PAGE_SIZE }, () => ({ name: 'Service' })) })
    .mockResolvedValueOnce(failure)
  const query = { select: () => query, eq: () => query, is: () => query, order: () => query, range }
  const db = { from: () => query } as unknown as SupabaseClient
  await expect(getPriceBookItems(db, 'company', { requireComplete: true })).rejects.toThrow('complete price book')
  expect(range).toHaveBeenLastCalledWith(PRICE_BOOK_PAGE_SIZE, 2 * PRICE_BOOK_PAGE_SIZE - 1)
})
