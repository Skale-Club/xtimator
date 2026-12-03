// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientFormValues } from '@/lib/schemas/client'

const { createClient, from, revalidatePath } = vi.hoisted(() => ({
  createClient: vi.fn(),
  from: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ createClient }))
vi.mock('@/lib/queries/active-company', () => ({ getActiveCompanyId: async () => 'company-1' }))
vi.mock('@/lib/demo/guard', () => ({ assertWritable: async () => null }))
vi.mock('@/lib/billing/access-guard', () => ({ billingEditDenied: async () => null }))
vi.mock('@/lib/storage/server', () => ({ serverStorage: vi.fn() }))
vi.mock('@/lib/image/webp', () => ({ convertImageToWebp: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath }))

import { updateClientFieldsAction } from '@/lib/actions/client'

const client = {
  id: 'client-1',
  company_id: 'company-1',
  name: 'Taylor Smith',
  email: 'Taylor+jobs@example.test',
  phone: '+15550001234',
  notes: 'Existing note',
}

function updateQuery(data: unknown, error: { message: string } | null = null) {
  return {
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data, error }),
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  createClient.mockResolvedValue({
    from,
    auth: { getClaims: async () => ({ data: { claims: { sub: 'user-1' } } }) },
  })
})

describe('updateClientFieldsAction', () => {
  it('saves only the submitted fields, returns the confirmed row and revalidates the detail and list', async () => {
    const query = updateQuery(client)
    from.mockReturnValueOnce(query)

    const result = await updateClientFieldsAction(client.id, { email: ' Taylor+jobs@EXAMPLE.TEST ', phone: undefined })

    expect(result).toEqual({ data: client })
    expect(from).toHaveBeenCalledExactlyOnceWith('clients')
    expect(query.update).toHaveBeenCalledExactlyOnceWith({ email: 'Taylor+jobs@example.test' })
    expect(query.eq.mock.calls).toEqual([
      ['id', client.id],
      ['company_id', client.company_id],
    ])
    expect(query.select).toHaveBeenCalledTimes(1)
    expect(query.single).toHaveBeenCalledTimes(1)
    expect(revalidatePath.mock.calls).toEqual([['/clients'], ['/clients/client-1']])
  })

  it('can clear a field and update the address group without writing other columns', async () => {
    const query = updateQuery(client)
    from.mockReturnValueOnce(query)

    await updateClientFieldsAction(client.id, { address: '123 Main St', city: 'Somerville', state: 'MA', zip: '' })

    expect(query.update).toHaveBeenCalledExactlyOnceWith({
      address: '123 Main St', city: 'Somerville', state: 'MA', zip: null,
    })
  })

  it('keeps writes for independent fields disjoint when both are submitted', async () => {
    const rename = updateQuery(client)
    const notes = updateQuery(client)
    from.mockReturnValueOnce(rename).mockReturnValueOnce(notes)

    await Promise.all([
      updateClientFieldsAction(client.id, { name: ' Taylor Smith ' }),
      updateClientFieldsAction(client.id, { notes: '' }),
    ])

    expect(rename.update).toHaveBeenCalledExactlyOnceWith({ name: 'Taylor Smith' })
    expect(notes.update).toHaveBeenCalledExactlyOnceWith({ notes: null })
  })

  const invalidPatches: Array<[string, unknown]> = [
    ['empty', {}],
    ['undefined-only', { notes: undefined }],
    ['unknown fields', { company_id: 'other-company', name: 'Taylor Smith' }],
    ['empty name', { name: '   ' }],
    ['invalid email', { email: 'not-an-email' }],
    ['invalid language', { preferred_language: 'fr' }],
  ]
  it.each(invalidPatches)('rejects %s before opening a database client', async (_label, patch) => {
    expect(await updateClientFieldsAction(client.id, patch as Partial<ClientFormValues>)).toHaveProperty('error')
    expect(createClient).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it.each([null, { message: 'No matching row' }])('does not confirm or revalidate an unconfirmed update (%j)', async (error) => {
    from.mockReturnValueOnce(updateQuery(null, error))

    expect(await updateClientFieldsAction(client.id, { phone: '' })).toEqual({
      error: 'Failed to update client. Please try again.',
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})
