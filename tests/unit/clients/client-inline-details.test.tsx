import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientDetail } from '@/lib/queries/clients'
import { ScopedLanguageProvider } from '@/lib/i18n/language-context'
import { noticeText } from '../../helpers/localized-notice'

const { update, success } = vi.hoisted(() => ({ update: vi.fn(), success: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('sonner', () => ({ toast: { success, error: vi.fn() } }))
vi.mock('@/lib/actions/client', () => ({ updateClientFieldsAction: update, deleteClientAction: vi.fn() }))
vi.mock('@/components/clients/client-avatar-upload', () => ({ ClientAvatarUpload: () => null }))
vi.mock('@/components/clients/client-breadcrumb', () => ({ ClientBreadcrumb: ({ clientName }: { clientName: string }) => <nav>{clientName}</nav> }))

import { ClientDetailView } from '@/components/clients/client-detail-view'

const client: ClientDetail = {
  id: 'client-one', name: 'Alex Smith', email: 'alex@example.test', phone: '+16175550105', logo_url: null,
  created_at: '2026-01-01', project_count: 0, address: '12 Oak Street', city: 'Boston', state: 'MA', zip: '02101', notes: 'Morning visits', preferred_language: null,
}
const view = (value = client) => render(<ClientDetailView client={value} projects={[]} currencyCode="USD" />)
const edit = (label: string) => fireEvent.click(screen.getByRole('button', { name: `Edit: ${label}` }))
const save = (label: string) => fireEvent.submit(screen.getByRole('form', { name: `Edit: ${label}` }))

beforeEach(() => {
  vi.clearAllMocks()
  update.mockImplementation(async (_id, patch) => ({ data: { ...client, ...patch, email: patch.email?.trim() ?? client.email } }))
})
afterEach(cleanup)

describe('inline client details', () => {
  it('opens all six editable groups inline, including an unset language, without a dialog', () => {
    view()
    for (const label of ['Name', 'Phone', 'Email', 'Address', 'Preferred estimate language', 'Notes']) {
      edit(label)
      expect(screen.getByRole('form', { name: `Edit: ${label}` })).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      fireEvent.click(within(screen.getByRole('form', { name: `Edit: ${label}` })).getByRole('button', { name: 'Cancel' }))
    }
    expect(update).not.toHaveBeenCalled()
  })

  it('saves only name and updates the heading and breadcrumb', async () => {
    view(); edit('Name')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Taylor Jones  ' } })
    save('Name')
    await screen.findByRole('heading', { level: 1, name: 'Taylor Jones' })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Taylor Jones')
    expect(screen.getByRole('navigation').textContent).toBe('Taylor Jones')
    expect(update).toHaveBeenCalledWith(client.id, { name: 'Taylor Jones' })
    expect(success).toHaveBeenCalledTimes(1)
    expect(noticeText(success.mock.calls[0][0], 'en')).toBe('Client updated')
    expect(success.mock.calls[0][1]).toEqual({ id: `client-updated-${client.id}`, position: 'top-center' })
  })

  it('uses newer server contact data after a local save and preserves another open edit', async () => {
    const { rerender } = view()
    edit('Email')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'local@example.test' } })
    save('Email')
    await waitFor(() => {
      expect(screen.getAllByRole('link', { name: 'Email' })[0].getAttribute('href')).toBe('mailto:local@example.test')
    })

    edit('Notes')
    const notes = screen.getByLabelText('Notes') as HTMLTextAreaElement
    fireEvent.change(notes, { target: { value: 'Unsubmitted notes' } })
    rerender(<ClientDetailView client={{ ...client, email: 'server@example.test' }} projects={[]} currencyCode="USD" />)

    expect(screen.getAllByRole('link', { name: 'Email' })[0].getAttribute('href')).toBe('mailto:server@example.test')
    expect(screen.getByLabelText('Notes')).toBe(notes)
    expect(notes.value).toBe('Unsubmitted notes')
    expect(document.activeElement).toBe(notes)
  })

  it('links an empty client project list to filtered Projects without offering creation', () => {
    view({ ...client, id: 'client/+one' })
    expect(screen.getByRole('link', { name: 'View projects' }).getAttribute('href')).toBe('/projects?client=client%2F%2Bone')
    expect(screen.queryByRole('button', { name: /new project|create project/i })).toBeNull()
    expect(screen.queryByRole('link', { name: /new project|create project/i })).toBeNull()
  })

  it('keeps invalid drafts for correction and makes no request', async () => {
    view(); edit('Email')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'bad address' } })
    save('Email')
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Invalid email')
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('bad address')
    expect(update).not.toHaveBeenCalled(); expect(success).not.toHaveBeenCalled()
  })

  it('relocalizes an existing validation error and keeps the draft when language changes', async () => {
    const content = (language: 'en' | 'pt' | 'es') => (
      <ScopedLanguageProvider language={language}>
        <ClientDetailView client={client} projects={[]} currencyCode="USD" />
      </ScopedLanguageProvider>
    )
    const { rerender } = render(content('en'))
    edit('Email')
    const input = screen.getByLabelText('Email') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'bad address' } })
    save('Email')

    rerender(content('pt'))
    expect(screen.getByRole('alert').textContent).toBe('Informe um e-mail válido')
    rerender(content('es'))
    expect(screen.getByRole('alert').textContent).toBe('Introduce un correo electrónico válido')
    rerender(content('en'))
    expect(screen.getByRole('alert').textContent).toBe('Invalid email')
    expect(screen.getByLabelText('Email')).toBe(input)
    expect(input.value).toBe('bad address')
    expect(update).not.toHaveBeenCalled()
  })

  it('saves the address atomically and updates the Maps action', async () => {
    view(); edit('Address')
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Cambridge' } })
    save('Address')
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit: Address' })).toBeNull())
    expect(update).toHaveBeenCalledWith(client.id, { city: 'Cambridge' })
    expect(screen.getByRole('link', { name: 'Open in Maps' }).getAttribute('href')).toContain('Cambridge')
  })

  it('cancels with Escape and skips unchanged saves without a success toast', async () => {
    view(); edit('Notes')
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Unsaved' } })
    fireEvent.keyDown(screen.getByLabelText('Notes'), { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Edit: Notes' }).textContent).toBe(client.notes)
    edit('Email'); save('Email')
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit: Email' })).toBeNull())
    expect(update).not.toHaveBeenCalled(); expect(success).not.toHaveBeenCalled()
  })

  it('prevents duplicate submits and shows success only after confirmation', async () => {
    let resolve!: (value: unknown) => void
    update.mockImplementation(() => new Promise((done) => { resolve = done }))
    view(); edit('Email')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.test' } })
    save('Email'); save('Email')
    expect(update).toHaveBeenCalledTimes(1); expect(success).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Email') as HTMLInputElement).disabled).toBe(true)
    await act(async () => resolve({ data: { ...client, email: 'new@example.test' } }))
    expect(success).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('link', { name: 'Email' }).every((link) => link.getAttribute('href') === 'mailto:new@example.test')).toBe(true)
  })

  it('preserves edits to different fields when full-row responses arrive out of order', async () => {
    const finish: Record<string, (value: unknown) => void> = {}
    update.mockImplementation((_id, patch) => new Promise((done) => { finish[Object.keys(patch)[0]] = done }))
    view(); edit('Email'); edit('Notes')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.test' } })
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Evening visits' } })
    save('Email'); save('Notes')
    await act(async () => finish.notes({ data: { ...client, notes: 'Evening visits' } }))
    await act(async () => finish.email({ data: { ...client, email: 'new@example.test' } }))
    expect(screen.getByRole('button', { name: 'Edit: Notes' }).textContent).toBe('Evening visits')
    expect(screen.getByRole('button', { name: 'Edit: Email' }).textContent).toBe('new@example.test')
  })

  it('keeps a failed edit open for retry and preserves the confirmed contact action', async () => {
    update.mockResolvedValueOnce({ error: 'Internal provider details' })
    view(); edit('Email')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'retry@example.test' } })
    save('Email')
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Failed to update client. Please try again.')
    expect(screen.queryByText('Internal provider details')).toBeNull()
    expect(success).not.toHaveBeenCalled()
    expect(screen.getAllByRole('link', { name: 'Email' })[0].getAttribute('href')).toBe(`mailto:${client.email}`)
    save('Email')
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit: Email' })).toBeNull())
    expect(success).toHaveBeenCalledTimes(1)
  })

  it('does not steal focus from a second edit when a pending save finishes', async () => {
    let finish!: (value: unknown) => void
    update.mockImplementation(() => new Promise((done) => { finish = done }))
    view(); edit('Email')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.test' } })
    save('Email'); edit('Notes')
    expect(document.activeElement).toBe(screen.getByLabelText('Notes'))
    await act(async () => finish({ data: { ...client, email: 'new@example.test' } }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(document.activeElement).toBe(screen.getByLabelText('Notes'))
  })
})
