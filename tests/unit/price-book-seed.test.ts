import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, it, expect, vi } from 'vitest'
import { appendIndustryPriceBook, buildMergedFolders, seedIndustryPriceBook } from '@/lib/price-book-seed'

describe('buildMergedFolders', () => {
  it('returns the folders for a single industry', () => {
    const folders = buildMergedFolders(['house_cleaning'])
    expect(folders.length).toBeGreaterThan(0)
    // Every folder has a name and at least one item.
    for (const f of folders) {
      expect(f.name).toBeTruthy()
      expect(f.items.length).toBeGreaterThan(0)
    }
  })

  it('does NOT double-seed the legacy "cleaning" alias of house_cleaning', () => {
    const single = buildMergedFolders(['house_cleaning'])
    const withAlias = buildMergedFolders(['house_cleaning', 'cleaning'])
    expect(withAlias.length).toBe(single.length)
  })

  it('merges folders from multiple distinct industries with unique names', () => {
    const houseOnly = buildMergedFolders(['house_cleaning'])
    const windowOnly = buildMergedFolders(['window_cleaning'])
    const merged = buildMergedFolders(['house_cleaning', 'window_cleaning'])

    expect(merged.length).toBe(houseOnly.length + windowOnly.length)
    const names = merged.map((f) => f.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('skips unknown industry ids', () => {
    expect(buildMergedFolders(['not_a_real_industry'])).toEqual([])
  })

  it('returns an empty array for no industries', () => {
    expect(buildMergedFolders([])).toEqual([])
  })
})

function createSeedClient({
  itemCount = 0,
  folders = [],
}: {
  itemCount?: number
  folders?: Array<{ name: string; sort_order: number }>
} = {}) {
  const insertItems = vi.fn().mockResolvedValue({ error: null })
  const insertFolder = vi.fn(() => ({
    select: () => ({
      single: async (): Promise<{ data: { id: string }; error: null }> => ({
        data: { id: `folder-${insertFolder.mock.calls.length}` },
        error: null,
      }),
    }),
  }))
  const from = vi.fn((table: string) => {
    if (table === 'company_price_book') {
      return {
        select: () => ({ eq: async () => ({ count: itemCount }) }),
        insert: insertItems,
      }
    }
    if (table === 'price_book_folders') {
      return {
        select: () => ({ eq: async () => ({ count: folders.length, data: folders }) }),
        insert: insertFolder,
      }
    }
    throw new Error(`Unexpected table: ${table}`)
  })

  return { client: { from } as unknown as SupabaseClient, insertFolder, insertItems }
}

describe('starter price-book persistence', () => {
  const companyId = 'company-1'
  const industry = 'house_cleaning'
  const defaults = buildMergedFolders([industry])

  it('seeds products without stock photos and preserves their order, prices and currency', async () => {
    const { client, insertFolder, insertItems } = createSeedClient()

    await seedIndustryPriceBook(client, companyId, industry, 'CAD')

    expect(insertFolder.mock.calls).toEqual(defaults.map((folder, index) => [{
      company_id: companyId,
      name: folder.name,
      sort_order: index,
    }]))
    expect(insertItems.mock.calls).toEqual(defaults.map((folder, index) => [
      folder.items.map((item) => ({
        company_id: companyId,
        folder_id: `folder-${index + 1}`,
        name: item.name,
        unit: item.unit,
        unit_price: item.unit_price,
        notes: item.notes ?? null,
        image_url: null,
        currency_code: 'CAD',
      })),
    ]))
  })

  it.each([
    { itemCount: 1, folders: [] },
    { itemCount: 0, folders: [{ name: 'Existing folder', sort_order: 0 }] },
  ])('skips onboarding seed when products or folders already exist (%j)', async (existing) => {
    const { client, insertFolder, insertItems } = createSeedClient(existing)

    await seedIndustryPriceBook(client, companyId, industry)

    expect(insertFolder).not.toHaveBeenCalled()
    expect(insertItems).not.toHaveBeenCalled()
  })

  it('appends missing starter folders without stock photos and skips existing names', async () => {
    const [existing, ...missing] = defaults
    const { client, insertFolder, insertItems } = createSeedClient({
      itemCount: 1,
      folders: [{ name: existing.name, sort_order: 7 }],
    })

    await appendIndustryPriceBook(client, companyId, [industry], 'CAD')

    expect(insertFolder.mock.calls).toEqual(missing.map((folder, index) => [{
      company_id: companyId,
      name: folder.name,
      sort_order: 8 + index,
    }]))
    expect(insertItems.mock.calls).toEqual(missing.map((folder, index) => [
      folder.items.map((item) => expect.objectContaining({
        company_id: companyId,
        folder_id: `folder-${index + 1}`,
        name: item.name,
        image_url: null,
        currency_code: 'CAD',
      })),
    ]))
  })
})
