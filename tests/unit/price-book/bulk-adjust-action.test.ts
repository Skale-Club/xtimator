import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  // lib/queries/auth.ts wraps getCachedCompany in unstable_cache at import time.
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}))

// getAuthContext resolves the active company via getActiveCompanyId() (cookie-based);
// mock it so the action doesn't call cookies() outside a request scope.
vi.mock('@/lib/queries/active-company', () => ({
  getActiveCompanyId: vi.fn().mockResolvedValue('company-123'),
}))

import { createClient } from '@/lib/supabase/server'
import { bulkAdjustPriceBookFolder } from '@/lib/actions/price-book'

const rpc = vi.fn()
const getClaims = vi.fn()
const getCompany = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1' } } })
  getCompany.mockResolvedValue({ data: { id: 'company-123' } })
  rpc.mockResolvedValue({ data: 2, error: null })
  vi.mocked(createClient).mockResolvedValue({
    auth: { getClaims },
    from: vi.fn((table: string) => table === 'companies' ? {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: getCompany,
    } : undefined),
    rpc,
  } as unknown as Awaited<ReturnType<typeof createClient>>)
})

describe('bulkAdjustPriceBookFolder', () => {
  it('sends the company, folder and percent to the atomic update', async () => {
    await expect(bulkAdjustPriceBookFolder('folder-labor', 10)).resolves.toEqual({ data: { updated: 2 } })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('adjust_price_book_folder', {
      p_company_id: 'company-123', p_folder_id: 'folder-labor', p_percent: 10,
    })
  })
  it('passes a null folder for uncategorized entries', async () => {
    await bulkAdjustPriceBookFolder(null, -10)
    expect(rpc).toHaveBeenCalledWith('adjust_price_book_folder', expect.objectContaining({ p_folder_id: null, p_percent: -10 }))
  })
  it('reports an empty folder', async () => {
    rpc.mockResolvedValue({ data: 0, error: null })
    await expect(bulkAdjustPriceBookFolder(null, 5)).resolves.toEqual({ error: 'No items found in that folder.' })
  })
  it('reports an update error', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'update failed' } })
    await expect(bulkAdjustPriceBookFolder(null, 5)).resolves.toEqual({ error: 'Failed to apply price adjustment.' })
  })
  it('requires authentication and an active company', async () => {
    getClaims.mockResolvedValueOnce({ data: null })
    await expect(bulkAdjustPriceBookFolder(null, 5)).resolves.toEqual({ error: 'Not authenticated' })
    getCompany.mockResolvedValueOnce({ data: null })
    await expect(bulkAdjustPriceBookFolder(null, 5)).resolves.toEqual({ error: 'No company found' })
    expect(rpc).not.toHaveBeenCalled()
  })
})
