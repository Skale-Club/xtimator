import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { ChangeOrderShareSheet } from '@/components/workspace/change-orders/change-order-share-sheet'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/i18n/use-translation', () => ({
  useTranslation: () => ({ t: (s: string) => s, language: 'en' }),
}))

const writeText = vi.fn().mockResolvedValue(undefined)

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(() => {
  cleanup()
  writeText.mockClear()
  vi.restoreAllMocks()
})

function renderSheet(over: Partial<React.ComponentProps<typeof ChangeOrderShareSheet>> = {}) {
  const version = '2026-11-16T09:00:00.000Z'
  const markShared = vi.fn().mockResolvedValue({ data: { sent_at: version, updated_at: version } })
  const onShared = vi.fn()
  render(
    <ChangeOrderShareSheet
      open
      onOpenChange={() => {}}
      number={2}
      title="Extra coat"
      total={800}
      currencyCode="USD"
      projectName="Two-bedroom repaint"
      clientName="Ava Thompson"
      shareToken="tok-123"
      alreadyShared={false}
      markShared={markShared}
      onShared={onShared}
      {...over}
    />,
  )
  return { markShared, onShared }
}

const LINK = `${window.location.origin}/change-order/tok-123`

describe('ChangeOrderShareSheet', () => {
  it('shows the readable link and the default message for an already shared addition', () => {
    renderSheet({ alreadyShared: true })
    expect(screen.getByTestId('change-order-share-url').textContent).toBe(LINK)
    const message = screen.getByRole('textbox', { name: 'Ready message' }) as HTMLTextAreaElement
    expect(message.value).toBe(
      'Hi Ava, here is change order #2 for Two-bedroom repaint: Extra coat. It adds $800.00 to the contract. Please review and approve it here:',
    )
  })

  it('words a credit as removing from the contract', () => {
    renderSheet({ total: -150 })
    const message = screen.getByRole('textbox', { name: 'Ready message' }) as HTMLTextAreaElement
    expect(message.value).toContain('It removes $150.00 from the contract.')
  })

  it('requires confirmed activation before displaying the link or enabling copy', async () => {
    const { markShared, onShared } = renderSheet()
    expect(screen.queryByTestId('change-order-share-url')).toBeNull()
    expect((screen.getByRole('button', { name: 'Copy message' }) as HTMLButtonElement).disabled).toBe(true)
    expect(markShared).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Enable sharing' }))
    await screen.findByTestId('change-order-share-url')
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK))
    await waitFor(() => expect(markShared).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1))

    // A second copy (message this time) does not mark it again.
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
    expect(markShared).toHaveBeenCalledTimes(1)
  })

  it('Copy message appends the link to the (edited) message', async () => {
    renderSheet({ alreadyShared: true })
    const message = screen.getByRole('textbox', { name: 'Ready message' })
    fireEvent.change(message, { target: { value: 'Please look at this.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`Please look at this.\n\n${LINK}`))
  })

  it('keeps the destination hidden after a failed activation and supports a retry', async () => {
    const markShared = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { sent_at: 'sent', updated_at: 'version' } })
    renderSheet({ markShared })
    fireEvent.click(screen.getByRole('button', { name: 'Enable sharing' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not enable the link')
    expect(screen.queryByRole('link', { name: 'Open' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Enable sharing' }))
    const link = await screen.findByRole('link', { name: 'Open' })
    expect(link.getAttribute('href')).toBe(LINK)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(markShared).toHaveBeenCalledTimes(2)
  })

  it('keeps manual copy and the open link available when clipboard permission is denied', async () => {
    writeText.mockRejectedValueOnce(new Error('permission denied'))
    renderSheet({ alreadyShared: true })
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK))
    expect(screen.getByTestId('change-order-share-url').textContent).toBe(LINK)
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe(LINK)
  })

  it('does not mark again when it was already shared', async () => {
    const { markShared } = renderSheet({ alreadyShared: true })
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(markShared).not.toHaveBeenCalled()
  })
})
