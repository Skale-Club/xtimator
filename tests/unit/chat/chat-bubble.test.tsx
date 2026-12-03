/**
 * ChatBubble — the floating launcher/panel that activates the in-app chat.
 *
 * Contract under test:
 *   - Closed = launcher only; NO chat data is fetched until first open (the
 *     bubble is mounted in the app-shell layout on every page — it must be free).
 *   - Non-entitled tier → the panel shows the upgrade card and fetches nothing.
 *   - Entitled → first open lazily loads the history list and resumes the most
 *     recent conversation into the (stubbed) ChatThread.
 *   - Close hides the panel but keeps it mounted (state survives reopen);
 *     "New chat" resets the thread to a fresh null-id state.
 */
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { act, cleanup, createEvent, render, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/lib/i18n/use-translation', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const listChatConversations = vi.fn()
const getChatThread = vi.fn()
const deleteChatConversation = vi.fn()
vi.mock('@/lib/actions/chat', () => ({
  listChatConversations: (...a: unknown[]) => listChatConversations(...a),
  getChatThread: (...a: unknown[]) => getChatThread(...a),
  deleteChatConversation: (...a: unknown[]) => deleteChatConversation(...a),
}))

// The real ChatThread drives useChat/transport — out of scope here. The stub
// surfaces the props the bubble is responsible for wiring.
vi.mock('@/components/chat/chat-thread', () => ({
  ChatThread: ({ conversationId, embedded }: { conversationId: string | null; embedded?: boolean }) => (
    <div data-testid="chat-thread" data-conversation-id={conversationId ?? ''} data-embedded={String(!!embedded)}>
      <div role="log" aria-label="Conversation" style={{ overflowY: 'auto' }}>
        <p>Conversation body</p>
      </div>
      <textarea aria-label="Message" />
    </div>
  ),
}))

import { ChatBubble } from '@/components/chat/chat-bubble'

function mockPhoneMotion(reducedMotion = false) {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query === '(max-width: 639px)' || (reducedMotion && query === '(prefers-reduced-motion: reduce)'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })))
}

function advanceMotion(ms: number) {
  act(() => { vi.advanceTimersByTime(ms) })
}

function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', target: HTMLElement, clientY: number, time: number, pointerType = 'touch') {
  const event = createEvent[type](target, {
    pointerId: 1, pointerType, clientX: 100, clientY, button: 0, buttons: type === 'pointerUp' ? 0 : 1,
  })
  Object.defineProperty(event, 'timeStamp', { value: time })
  fireEvent(target, event)
}

function touchEvent(type: 'touchStart' | 'touchMove' | 'touchEnd', target: HTMLElement, x: number, y: number, time: number) {
  const touch = { identifier: 4, clientX: x, clientY: y }
  const event = createEvent[type](target, {
    touches: type === 'touchEnd' ? [] : [touch],
    changedTouches: [touch],
    cancelable: true,
  })
  Object.defineProperty(event, 'timeStamp', { value: time })
  fireEvent(target, event)
  return event
}

function drawerOffset(node: HTMLElement) {
  const percent = Number(node.style.transform.match(/, ([\d.]+)%,/)?.[1] ?? 0)
  return percent * Number.parseFloat(node.style.height) / 100
}

beforeEach(() => {
  listChatConversations.mockReset()
  getChatThread.mockReset()
  deleteChatConversation.mockReset()
  deleteChatConversation.mockResolvedValue(true)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ChatBubble', () => {
  it('renders only the launcher while closed and fetches nothing', () => {
    const { getByLabelText, queryByRole } = render(<ChatBubble chatEnabled={true} />)
    expect(getByLabelText('Open chat assistant')).toBeTruthy()
    expect(queryByRole('dialog')).toBeNull()
    expect(listChatConversations).not.toHaveBeenCalled()
  })

  it('shows the upgrade card (and fetches nothing) when the tier is not entitled', () => {
    const { getByLabelText, getByText, queryByTestId } = render(
      <ChatBubble chatEnabled={false} />,
    )
    fireEvent.click(getByLabelText('Open chat assistant'))
    expect(getByText('In-app chat is a Pro feature')).toBeTruthy()
    expect(getByText('Upgrade your plan').closest('a')?.getAttribute('href')).toBe(
      '/settings/billing',
    )
    expect(queryByTestId('chat-thread')).toBeNull()
    expect(listChatConversations).not.toHaveBeenCalled()
  })

  it('lazily loads history and resumes the latest conversation on first open', async () => {
    listChatConversations.mockResolvedValue([
      { id: 'conv-2', title: 'Newer', updated_at: '2026-07-01T10:00:00Z' },
      { id: 'conv-1', title: 'Older', updated_at: '2026-06-01T10:00:00Z' },
    ])
    getChatThread.mockResolvedValue({ id: 'conv-2', messages: [], votes: {} })

    const { getByLabelText, getByTestId } = render(<ChatBubble chatEnabled={true} />)
    fireEvent.click(getByLabelText('Open chat assistant'))

    await waitFor(() => {
      expect(getByTestId('chat-thread').getAttribute('data-conversation-id')).toBe('conv-2')
    })
    expect(getByTestId('chat-thread').getAttribute('data-embedded')).toBe('true')
    expect(listChatConversations).toHaveBeenCalledTimes(1)
    expect(getChatThread).toHaveBeenCalledWith('conv-2')
  })

  it('close hides the panel but keeps it mounted; reopen does not refetch', async () => {
    listChatConversations.mockResolvedValue([])

    const { getByLabelText, getByRole, queryByLabelText } = render(
      <ChatBubble chatEnabled={true} />,
    )
    fireEvent.click(getByLabelText('Open chat assistant'))
    await waitFor(() => expect(listChatConversations).toHaveBeenCalledTimes(1))

    fireEvent.click(getByLabelText('Close chat'))
    // Panel stays in the DOM (hidden) so in-flight chat state survives.
    expect(getByRole('dialog', { hidden: true })).toBeTruthy()
    expect(queryByLabelText('Open chat assistant')).toBeTruthy()

    fireEvent.click(getByLabelText('Open chat assistant'))
    await waitFor(() => expect(listChatConversations).toHaveBeenCalledTimes(1))
  })

  it('"New chat" resets the thread to a fresh null-id state', async () => {
    listChatConversations.mockResolvedValue([
      { id: 'conv-1', title: 'Older', updated_at: '2026-06-01T10:00:00Z' },
    ])
    getChatThread.mockResolvedValue({ id: 'conv-1', messages: [], votes: {} })

    const { getByLabelText, getByTestId } = render(<ChatBubble chatEnabled={true} />)
    fireEvent.click(getByLabelText('Open chat assistant'))
    await waitFor(() => {
      expect(getByTestId('chat-thread').getAttribute('data-conversation-id')).toBe('conv-1')
    })

    fireEvent.click(getByLabelText('New chat'))
    expect(getByTestId('chat-thread').getAttribute('data-conversation-id')).toBe('')
  })

  it('deletes a conversation from the history menu and resets the thread when active', async () => {
    listChatConversations.mockResolvedValue([
      { id: 'conv-1', title: 'Only chat', updated_at: '2026-06-01T10:00:00Z' },
    ])
    getChatThread.mockResolvedValue({ id: 'conv-1', messages: [], votes: {} })

    const { getByLabelText, getByTestId } = render(<ChatBubble chatEnabled={true} />)
    fireEvent.click(getByLabelText('Open chat assistant'))
    await waitFor(() => {
      expect(getByTestId('chat-thread').getAttribute('data-conversation-id')).toBe('conv-1')
    })

    // Open the history dropdown (Radix opens on pointerdown), then delete the row.
    fireEvent.pointerDown(
      getByLabelText('Chat history'),
      { pointerId: 1, button: 0, ctrlKey: false },
    )
    await waitFor(() => expect(getByLabelText('Delete conversation')).toBeTruthy())
    fireEvent.click(getByLabelText('Delete conversation'))

    await waitFor(() => expect(deleteChatConversation).toHaveBeenCalledWith('conv-1'))
    // The deleted conversation was active → the thread resets to a fresh chat.
    expect(getByTestId('chat-thread').getAttribute('data-conversation-id')).toBe('')
  })
})

describe('ChatBubble phone drawer motion', () => {
  it('paints the drag once per frame and can be grabbed again as it springs back', () => {
    mockPhoneMotion()
    const { getByLabelText, getByRole, getByTestId } = render(<ChatBubble chatEnabled={false} />)
    fireEvent.click(getByLabelText('Open chat assistant'))
    const drawer = getByRole('dialog')
    const grabber = getByTestId('chat-grabber')
    advanceMotion(400)
    expect(drawerOffset(drawer)).toBe(0)

    pointer('pointerDown', grabber, 200, 0)
    pointer('pointerMove', grabber, 230, 100)
    pointer('pointerMove', grabber, 260, 200)
    expect(drawerOffset(drawer)).toBe(0)
    advanceMotion(16)
    expect(drawerOffset(drawer)).toBeCloseTo(60)

    pointer('pointerUp', grabber, 260, 300)
    expect(drawerOffset(drawer)).toBeCloseTo(60)
    advanceMotion(32)
    const returning = drawerOffset(drawer)
    expect(returning).toBeGreaterThan(0)
    expect(returning).toBeLessThan(60)

    pointer('pointerDown', grabber, 200, 400)
    advanceMotion(32)
    expect(drawerOffset(drawer)).toBe(returning)
    pointer('pointerMove', grabber, 235, 460)
    advanceMotion(16)
    expect(drawerOffset(drawer)).toBeCloseTo(returning + 35)

    pointer('pointerCancel', grabber, 235, 470)
    expect(drawerOffset(drawer)).toBeCloseTo(returning + 35)
    advanceMotion(400)
    expect(drawerOffset(drawer)).toBe(0)
    expect(getByRole('dialog')).toBe(drawer)
  })

  it('uses downward release speed to dismiss a short flick from its current offset', () => {
    mockPhoneMotion()
    const { getByLabelText, getByRole, getByTestId } = render(<ChatBubble chatEnabled={false} />)
    fireEvent.click(getByLabelText('Open chat assistant'))
    const drawer = getByRole('dialog')
    const grabber = getByTestId('chat-grabber')
    advanceMotion(400)

    pointer('pointerDown', grabber, 200, 0)
    pointer('pointerMove', grabber, 245, 20)
    advanceMotion(16)
    pointer('pointerUp', grabber, 245, 25)
    expect(drawerOffset(drawer)).toBeCloseTo(45)
    expect(drawer.hidden).toBe(false)
    expect(drawer.hasAttribute('inert')).toBe(true)
    advanceMotion(32)
    expect(drawerOffset(drawer)).toBeGreaterThan(45)
    advanceMotion(400)
    expect(drawer.hidden).toBe(true)
    expect(document.activeElement).toBe(getByLabelText('Open chat assistant'))
  })

  it('reverses a closing drawer without losing focus, draft or thread', async () => {
    mockPhoneMotion()
    listChatConversations.mockResolvedValue([])
    const { getByLabelText, getByRole } = render(<ChatBubble chatEnabled />)
    await act(async () => { fireEvent.click(getByLabelText('Open chat assistant')) })
    const drawer = getByRole('dialog')
    const input = getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    advanceMotion(400)
    input.focus()
    fireEvent.change(input, { target: { value: 'A draft that stays mounted' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    const launcher = getByLabelText('Open chat assistant')
    expect(document.activeElement).toBe(launcher)
    advanceMotion(32)
    const closing = drawerOffset(drawer)
    expect(closing).toBeGreaterThan(0)

    fireEvent.click(launcher)
    expect(document.activeElement).toBe(drawer)
    expect(drawerOffset(drawer)).toBe(closing)
    advanceMotion(400)
    expect(drawer.hidden).toBe(false)
    expect(drawerOffset(drawer)).toBe(0)
    expect(getByRole('textbox', { name: 'Message' })).toBe(input)
    expect(input.value).toBe('A draft that stays mounted')
    expect(listChatConversations).toHaveBeenCalledTimes(1)
  })

  it('keeps native body scrolling until a downward swipe starts at the top', async () => {
    mockPhoneMotion()
    listChatConversations.mockResolvedValue([])
    const { getByLabelText, getByRole, getByText } = render(<ChatBubble chatEnabled />)
    await act(async () => { fireEvent.click(getByLabelText('Open chat assistant')) })
    advanceMotion(400)
    const drawer = getByRole('dialog')
    const log = getByRole('log')
    const body = getByText('Conversation body')
    Object.defineProperty(log, 'clientHeight', { value: 200 })
    Object.defineProperty(log, 'scrollHeight', { value: 500 })
    log.scrollTop = 80

    touchEvent('touchStart', body, 100, 240, 10)
    expect(touchEvent('touchMove', body, 100, 420, 150).defaultPrevented).toBe(false)
    touchEvent('touchEnd', body, 100, 420, 190)
    advanceMotion(16)
    expect(drawerOffset(drawer)).toBe(0)

    log.scrollTop = 0
    touchEvent('touchStart', body, 100, 240, 500)
    expect(touchEvent('touchMove', body, 100, 200, 550).defaultPrevented).toBe(false)
    touchEvent('touchEnd', body, 100, 200, 590)

    touchEvent('touchStart', body, 100, 240, 600)
    expect(touchEvent('touchMove', body, 130, 250, 610).defaultPrevented).toBe(false)
    touchEvent('touchEnd', body, 130, 250, 615)
    touchEvent('touchStart', body, 100, 240, 620)
    expect(touchEvent('touchMove', body, 100, 420, 920).defaultPrevented).toBe(false)
    touchEvent('touchEnd', body, 100, 420, 950)
    advanceMotion(16)
    expect(drawerOffset(drawer)).toBe(0)

    touchEvent('touchStart', body, 100, 240, 1000)
    expect(touchEvent('touchMove', body, 100, 420, 1100).defaultPrevented).toBe(true)
    advanceMotion(16)
    expect(drawerOffset(drawer)).toBeCloseTo(180)
    touchEvent('touchEnd', body, 100, 420, 1200)
    advanceMotion(400)
    expect(drawer.hidden).toBe(true)
  })

  it.each(['mouse', 'pen'])('can cancel a phone body drag made with a %s pointer', async (pointerType) => {
    mockPhoneMotion()
    listChatConversations.mockResolvedValue([])
    const { getByLabelText, getByRole, getByText } = render(<ChatBubble chatEnabled />)
    await act(async () => { fireEvent.click(getByLabelText('Open chat assistant')) })
    const drawer = getByRole('dialog')
    const body = getByText('Conversation body')
    advanceMotion(400)

    pointer('pointerDown', body, 240, 10, pointerType)
    pointer('pointerMove', body, 330, 130, pointerType)
    advanceMotion(16)
    expect(drawerOffset(drawer)).toBeCloseTo(90)
    pointer('pointerCancel', body, 330, 160, pointerType)
    advanceMotion(400)
    expect(drawerOffset(drawer)).toBe(0)
    expect(drawer.hidden).toBe(false)
  })

  it('opens, returns from a short drag and minimizes immediately with reduced motion', () => {
    mockPhoneMotion(true)
    const { getByLabelText, getByRole, getByTestId } = render(<ChatBubble chatEnabled={false} />)
    fireEvent.click(getByLabelText('Open chat assistant'))
    const drawer = getByRole('dialog')
    expect(drawerOffset(drawer)).toBe(0)

    const grabber = getByTestId('chat-grabber')
    pointer('pointerDown', grabber, 200, 0)
    pointer('pointerMove', grabber, 260, 200)
    advanceMotion(16)
    expect(drawerOffset(drawer)).toBeCloseTo(60)
    pointer('pointerUp', grabber, 260, 300)
    expect(drawerOffset(drawer)).toBe(0)

    fireEvent.click(getByLabelText('Minimize chat'))
    expect(drawer.hidden).toBe(true)
    expect(document.activeElement).toBe(getByLabelText('Open chat assistant'))
  })
})
