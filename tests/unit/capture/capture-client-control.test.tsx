import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { noticeText } from '../../helpers/localized-notice'

const { link, unlink, create, success, error } = vi.hoisted(() => ({
  link: vi.fn(), unlink: vi.fn(), create: vi.fn(), success: vi.fn(), error: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: { success, error } }))
vi.mock('@/lib/actions/project', () => ({ linkProjectToClient: link, unlinkProjectFromClient: unlink }))
vi.mock('@/lib/actions/client', () => ({ createClientAction: create, updateClientAction: vi.fn(), removeClientLogo: vi.fn(), uploadClientLogoAction: vi.fn() }))
vi.mock('@/components/clients/client-logo-uploader', () => ({ ClientLogoUploader: () => null }))
vi.mock('@/components/ui/phone-input', () => ({ PhoneInput: () => null }))

import { CaptureClientControl } from '@/components/capture/capture-client-control'

function Capture() {
  const [clientId, setClientId] = useState<string | null>(null)
  return <><textarea aria-label="Job description" defaultValue="Paint the kitchen" /><CaptureClientControl projectId="draft-project" companyId="company-one" currentClientId={clientId} onClientChange={setClientId} /><button>Add photos</button></>
}

beforeEach(() => {
  vi.clearAllMocks()
  link.mockResolvedValue({ data: { linked: true } })
  unlink.mockResolvedValue({ data: { unlinked: true } })
  create.mockResolvedValue({ data: { id: 'new-client' } })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => [{ id: 'existing-client', name: 'Acme', email: null, phone: null }] }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function openCreation() {
  fireEvent.click(screen.getByRole('button', { name: 'Add client' }))
  fireEvent.click(await screen.findByRole('button', { name: 'New client' }))
  fireEvent.change(await screen.findByPlaceholderText('Client name'), { target: { value: 'New customer' } })
}

describe('capture client association', () => {
  it('selects and unlinks an existing client on this draft', async () => {
    render(<Capture />)
    fireEvent.click(screen.getByRole('button', { name: 'Add client' }))
    fireEvent.click(await screen.findByText('Acme'))
    await screen.findByRole('button', { name: 'Change client' })
    expect(link).toHaveBeenCalledWith('draft-project', 'existing-client')
    fireEvent.click(screen.getByRole('button', { name: 'Change client' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink client' }))
    await screen.findByRole('button', { name: 'Add client' })
    expect(unlink).toHaveBeenCalledWith('draft-project')
  })

  it('waits for confirmed linking after creation and keeps the description', async () => {
    let resolve!: (value: { data: { linked: boolean } }) => void
    link.mockImplementation(() => new Promise((done) => { resolve = done }))
    render(<Capture />)
    await openCreation()
    fireEvent.click(screen.getByRole('button', { name: 'Add Client' }))
    await waitFor(() => expect(link).toHaveBeenCalledWith('draft-project', 'new-client'))
    expect(screen.queryByRole('button', { name: 'Change client' })).toBeNull()
    expect(success.mock.calls.map(([message]) => noticeText(message, 'en'))).toEqual(['Client created'])
    resolve({ data: { linked: true } })
    await screen.findByRole('button', { name: 'Change client' })
    expect(success.mock.calls.map(([message]) => noticeText(message, 'en'))).toEqual(['Client created', 'Client linked'])
    expect((screen.getByLabelText('Job description') as HTMLTextAreaElement).value).toBe('Paint the kitchen')
  })

  it('reports a failed link without claiming success or resubmitting creation', async () => {
    link.mockResolvedValue({ error: 'Internal provider details' })
    render(<Capture />)
    await openCreation()
    fireEvent.click(screen.getByRole('button', { name: 'Add Client' }))
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1))
    expect(noticeText(error.mock.calls[0][0], 'en')).toBe('Could not finish linking the client.')
    await waitFor(() => expect(screen.queryByPlaceholderText('Client name')).toBeNull())
    expect(success.mock.calls.map(([message]) => noticeText(message, 'en'))).toEqual(['Client created'])
    expect(create).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Add client' })).toBeTruthy()
  })

  it('cancels a new client without saving or losing capture text', async () => {
    render(<Capture />)
    await openCreation()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByPlaceholderText('Client name')).toBeNull())
    expect(create).not.toHaveBeenCalled()
    expect(link).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Job description') as HTMLTextAreaElement).value).toBe('Paint the kitchen')
  })
})
