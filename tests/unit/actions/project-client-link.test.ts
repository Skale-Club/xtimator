// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { from, revalidatePath } = vi.hoisted(() => ({
  from: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from,
    auth: { getClaims: async () => ({ data: { claims: { sub: 'user-1' } } }) },
  }),
}))
vi.mock('@/lib/queries/active-company', () => ({ getActiveCompanyId: async () => 'company-1' }))
vi.mock('@/lib/demo/guard', () => ({ assertWritable: async () => null }))
vi.mock('@/lib/billing/access-guard', () => ({
  billingCreateDenied: async () => null,
  billingEditDenied: async () => null,
}))
vi.mock('next/cache', () => ({ revalidatePath }))
vi.mock('next/server', () => ({ after: vi.fn() }))

import {
  linkProjectToClient,
  resumeOrCreateDraftProjectAction,
  unlinkProjectFromClient,
} from '@/lib/actions/project'

const client = { id: 'client-1', name: 'Alex Smith', email: 'alex@example.test', phone: null }
const project = { id: 'project-1', company_id: 'company-1', status: 'draft' }

function query(data: unknown, error: { message: string } | null = null) {
  return {
    select: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data, error }),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  }
}

beforeEach(() => {
  from.mockReset()
  revalidatePath.mockClear()
})

describe('project client association', () => {
  it('looks up the selected client in the active company and confirms a scoped project update', async () => {
    const clientLookup = query(client)
    const projectUpdate = query({ id: project.id })
    from.mockReturnValueOnce(clientLookup).mockReturnValueOnce(projectUpdate)

    expect(await linkProjectToClient(project.id, client.id)).toEqual({ data: { linked: true } })
    expect(from.mock.calls).toEqual([['clients'], ['projects']])
    expect(clientLookup.eq).toHaveBeenCalledWith('company_id', project.company_id)
    expect(clientLookup.eq).toHaveBeenCalledWith('id', client.id)
    expect(projectUpdate.update).toHaveBeenCalledExactlyOnceWith({ client_id: client.id })
    expect(projectUpdate.eq).toHaveBeenCalledWith('company_id', project.company_id)
    expect(projectUpdate.eq).toHaveBeenCalledWith('id', project.id)
    expect(projectUpdate.select).toHaveBeenCalledExactlyOnceWith('id')
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/projects/project-1', 'layout')
  })

  it('rejects a client outside the active company before attempting a project update', async () => {
    const missingClient = query(null)
    from.mockReturnValueOnce(missingClient)

    expect(await linkProjectToClient(project.id, 'other-company-client')).toEqual({ error: 'Client not found' })
    expect(missingClient.eq).toHaveBeenCalledWith('company_id', project.company_id)
    expect(from.mock.calls).toEqual([['clients']])
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('does not confirm a link when the scoped update matches no project', async () => {
    from.mockReturnValueOnce(query(client)).mockReturnValueOnce(query(null))

    expect(await linkProjectToClient('other-company-project', client.id)).toHaveProperty('error')
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('scopes unlink to the active company and requires a matching project', async () => {
    const projectUpdate = query({ id: project.id })
    const missingProject = query(null)
    from.mockReturnValueOnce(projectUpdate).mockReturnValueOnce(missingProject)

    expect(await unlinkProjectFromClient(project.id)).toEqual({ data: { unlinked: true } })
    expect(projectUpdate.eq).toHaveBeenCalledWith('company_id', project.company_id)
    expect(projectUpdate.eq).toHaveBeenCalledWith('id', project.id)
    expect(projectUpdate.update).toHaveBeenCalledExactlyOnceWith({ client_id: null })
    expect(projectUpdate.select).toHaveBeenCalledExactlyOnceWith('id')

    expect(await unlinkProjectFromClient('other-company-project')).toHaveProperty('error')
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })
})

describe('capture draft client association', () => {
  it('attaches the validated client on a fresh draft and returns its summary immediately', async () => {
    const clientLookup = query(client)
    const draftInsert = query(project)
    from.mockReturnValueOnce(clientLookup).mockReturnValueOnce(draftInsert)

    expect(await resumeOrCreateDraftProjectAction(null, client.id)).toEqual({ data: { ...project, client } })
    expect(clientLookup.eq).toHaveBeenCalledWith('company_id', project.company_id)
    expect(draftInsert.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      company_id: project.company_id,
      client_id: client.id,
      status: 'draft',
    }))
  })

  it('continues to create an unlinked draft without a client query', async () => {
    const draftInsert = query(project)
    from.mockReturnValueOnce(draftInsert)

    expect(await resumeOrCreateDraftProjectAction(null)).toEqual({ data: { ...project, client: null } })
    expect(from.mock.calls).toEqual([['projects']])
    expect(draftInsert.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ client_id: null }))
  })

  it('rejects a client outside the active company without creating a draft', async () => {
    from.mockReturnValueOnce(query(null))

    expect(await resumeOrCreateDraftProjectAction(null, 'other-company-client')).toEqual({ error: 'Client not found' })
    expect(from.mock.calls).toEqual([['clients']])
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('resumes the active company draft with its saved client without replacing it', async () => {
    const draftLookup = query({ ...project, client })
    from.mockReturnValueOnce(draftLookup)

    expect(await resumeOrCreateDraftProjectAction(project.id, 'different-client')).toEqual({
      data: { ...project, client },
    })
    expect(from.mock.calls).toEqual([['projects']])
    expect(draftLookup.eq).toHaveBeenCalledWith('company_id', project.company_id)
    expect(draftLookup.eq).toHaveBeenCalledWith('client.company_id', project.company_id)
    expect(draftLookup.insert).not.toHaveBeenCalled()
  })
})
