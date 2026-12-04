'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { T } from '@/components/i18n/t'
/**
 * components/chat/chat-bubble.tsx — the floating chat launcher + panel.
 *
 * Activates the (previously dormant) in-app chat as a bubble available on every
 * app-shell page instead of a dedicated /chat route (which stays a redirect).
 * A client island mounted by app/(app)/layout.tsx, so it must stay cheap on
 * every page load: conversations + the latest thread load LAZILY on first open
 * via the owner-scoped server actions (listChatConversations / getChatThread) —
 * closed, it renders only the launcher button.
 *
 * Layout: the launcher can be dragged anywhere and snaps to the nearer side.
 * Phones get a pinned drawer that can be swiped down, while desktop windows
 * can be moved and resized inside the visible viewport. The panel stays
 * mounted so an in-flight stream or draft survives close and reopen.
 *
 * Entitlement: the server layout passes chatEnabled (getEntitlements(tier)) —
 * a non-entitled owner sees a compact upgrade card (same conversion copy as
 * ChatUpgradePrompt), mirroring the route's 403 chat_not_on_plan boundary.
 * The bubble is NOT mounted for the demo company or Support Mode (layout).
 */
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import Link from 'next/link'
import { SAVE_BAR_CLEARANCE_GAP, useSaveBarRect } from '@/lib/ui/save-bar-clearance'
import { animateDrawerSpring, DRAWER_DRAG_SLOP, DRAWER_REDUCED_MOTION_QUERY, getDrawerScrollers, isDrawerControl } from '@/lib/ui/drawer-motion'
import {
  MessageSquare,
  Minus,
  Grip,
  X,
  Plus,
  History,
  Sparkles,
  Loader2,
  Trash2,
} from 'lucide-react'
import type { UIMessage } from 'ai'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/i18n/use-translation'
import { Button } from '@/components/ui/button'
import { AppIcon } from '@/components/ui/app-icon'
import { useChatPanel } from '@/hooks/use-chat-panel'
import { useIsPhone } from '@/components/ui/use-is-phone'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  listChatConversations,
  getChatThread,
  deleteChatConversation,
  type ChatConversationSummary,
} from '@/lib/actions/chat'
import { ChatThread } from '@/components/chat/chat-thread'
import { useIsTwa } from '@/components/pwa/twa-provider'
import '@/lib/visual-viewport'

interface ThreadState {
  id: string | null
  messages: UIMessage[]
  votes: Record<string, boolean>
  /** Remount key — bumping it resets useChat state across switches (mirrors
   *  the /chat page's key={activeId ?? 'new'} contract). */
  key: number
}

// The launcher can be dragged anywhere (finger or mouse). On release it snaps to
// the nearer side edge and keeps its height; the spot is remembered per browser.
const SPOT_KEY = 'xtimator.chat-bubble.spot'
const BUBBLE_PX = 48
// Gap between the resting bubble and the side edge: --bubble-edge, set on the
// button (1.5rem phone, 2rem desktop) so the default spot and the snap match.
const EDGE = 'var(--bubble-edge)'
const DRAG_THRESHOLD_PX = 6
const WINDOW_TRAVEL_PX = 10
const FLICK_SPEED = 500 // px/s
const VELOCITY_TIMEOUT_MS = 80
const BODY_TOUCH_HOLD_MS = 250

interface SheetDrag {
  id: number
  captureTarget?: HTMLElement
  startY: number
  startOffset: number
  lastY: number
  lastTime: number
  velocity: number
}

interface BodyDragIntent {
  id: number
  startX: number
  startY: number
  startTime: number
  drag: SheetDrag | null
}

interface BubbleSpot {
  side: 'left' | 'right'
  /** Distance from the bottom of the viewport, px. */
  bottom: number
}

function readSpot(): BubbleSpot | null {
  try {
    const raw = window.localStorage.getItem(SPOT_KEY)
    if (!raw) return null
    const spot = JSON.parse(raw) as Partial<BubbleSpot>
    if ((spot.side === 'left' || spot.side === 'right') && typeof spot.bottom === 'number' && Number.isFinite(spot.bottom)) {
      return { side: spot.side, bottom: spot.bottom }
    }
  } catch { /* storage blocked or bad JSON: use the default spot */ }
  return null
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

export function ChatBubble({ chatEnabled, logoUrl }: { chatEnabled: boolean; logoUrl?: string | null }) {
  const isTwa = useIsTwa()
  const { t } = useTranslation()
  const [spot, setSpot] = useState<BubbleSpot | null>(null)
  const [dragAt, setDragAt] = useState<{ x: number; y: number } | null>(null)
  const drag = useRef<{ id: number; dx: number; dy: number; sx: number; sy: number; x: number; y: number; moved: boolean } | null>(null)
  // A drag ends with a click event on the button; this swallows that one click.
  const swallowClick = useRef(false)
  const [open, setOpen] = useState(false)

  useEffect(() => { setSpot(readSpot()) }, [])

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    drag.current = {
      id: event.pointerId,
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top,
      sx: event.clientX,
      sy: event.clientY,
      x: rect.left,
      y: rect.top,
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    if (!d.moved && Math.hypot(event.clientX - d.sx, event.clientY - d.sy) < DRAG_THRESHOLD_PX) return
    d.moved = true
    d.x = clamp(event.clientX - d.dx, 8, window.innerWidth - BUBBLE_PX - 8)
    d.y = clamp(event.clientY - d.dy, 8, window.innerHeight - BUBBLE_PX - 8)
    setDragAt({ x: d.x, y: d.y })
  }

  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    drag.current = null
    setDragAt(null)
    if (!d.moved) return
    swallowClick.current = true
    const next: BubbleSpot = {
      side: d.x + BUBBLE_PX / 2 < window.innerWidth / 2 ? 'left' : 'right',
      bottom: Math.round(window.innerHeight - d.y - BUBBLE_PX),
    }
    setSpot(next)
    try { window.localStorage.setItem(SPOT_KEY, JSON.stringify(next)) } catch { /* not remembered, still moved */ }
  }

  function onPointerCancel(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragAt(null)
  }

  // Inline position overrides the default Tailwind spot (bottom-24 /
  // lg:bottom-8, --bubble-edge from the right). The clamp keeps a saved spot on screen after the
  // window shrinks or the phone rotates.
  const launcherStyle: CSSProperties | undefined = dragAt
    ? { left: dragAt.x, top: dragAt.y, right: 'auto', bottom: 'auto', transition: 'none' }
    : spot
      ? {
          [spot.side]: EDGE,
          [spot.side === 'left' ? 'right' : 'left']: 'auto',
          top: 'auto',
          bottom: `clamp(8px, ${spot.bottom}px, calc(100dvh - ${BUBBLE_PX + 8}px))`,
        }
      : undefined
  const launcherRef = useRef<HTMLButtonElement>(null)

  // A visible save bar the bubble would sit on top of: lift the bubble just
  // above it (only then; a bubble beside the bar stays put), so Save is never
  // covered. Horizontal position never changes with the lift, so the current
  // rect is enough to test the overlap.
  const saveBar = useSaveBarRect()
  const [liftTo, setLiftTo] = useState<number | null>(null)
  useEffect(() => {
    const el = launcherRef.current
    if (!saveBar || !el || open) { setLiftTo(null); return }
    const r = el.getBoundingClientRect()
    const overlapsX = r.right > saveBar.left && r.left < saveBar.right
    setLiftTo(overlapsX ? Math.round(window.innerHeight - saveBar.top + SAVE_BAR_CLEARANCE_GAP) : null)
  }, [saveBar, open, spot])
  const baseBottom = spot ? `clamp(8px, ${spot.bottom}px, calc(100dvh - ${BUBBLE_PX + 8}px))` : 'var(--bubble-bottom)'
  const placedStyle: CSSProperties | undefined =
    liftTo !== null && !dragAt
      ? { ...launcherStyle, bottom: `max(${baseBottom}, ${liftTo}px)`, transition: 'bottom 200ms ease, transform 150ms, box-shadow 150ms' }
      : launcherStyle
  const panelRef = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  // Phones (< 640px): a drawer pinned to the bottom, like every other phone
  // overlay. No drag-to-move or resize; pulling the grab bar or header down closes it.
  const isPhone = useIsPhone()
  const panel = useChatPanel(isPhone)
  const [mounted, setMounted] = useState(false)
  const [panelHidden, setPanelHidden] = useState(false)
  const sheetDrag = useRef<SheetDrag | null>(null)
  const dragFrame = useRef(0)
  const cancelSpring = useRef<(() => void) | null>(null)
  // A fraction of the phone panel height keeps the transition pinned to the
  // visual viewport even if the keyboard changes its height mid-flight.
  const displacement = useRef(1)
  const closeVelocity = useRef(0)
  const panelStyle: CSSProperties & { '--chat-panel-height': string } = {
    left: panel.rect.x, top: panel.rect.y, width: panel.rect.width, height: panel.rect.height,
    '--chat-panel-height': `${panel.rect.height}px`,
    paddingBottom: isPhone ? 'env(safe-area-inset-bottom)' : undefined,
  }

  const paintMotion = useCallback((next: number) => {
    const node = panelRef.current
    if (!node) return
    const offset = clamp(next, 0, 1)
    displacement.current = offset
    const shift = isPhone ? `${offset * 100}%` : `${offset * WINDOW_TRAVEL_PX}px`
    node.style.transform = offset > 0 ? `translate3d(0, ${shift}, 0)` : ''
    node.style.opacity = !isPhone && offset > 0 ? String(1 - offset) : ''
    if (scrimRef.current) scrimRef.current.style.opacity = String(1 - offset)
  }, [isPhone])

  const stopSpring = useCallback(() => {
    cancelSpring.current?.()
    cancelSpring.current = null
  }, [])

  const clearSheetDrag = useCallback(() => {
    if (dragFrame.current) cancelAnimationFrame(dragFrame.current)
    dragFrame.current = 0
    const active = sheetDrag.current
    sheetDrag.current = null
    if (active?.captureTarget?.hasPointerCapture?.(active.id)) active.captureTarget.releasePointerCapture(active.id)
  }, [])

  const settleMotion = useCallback((target: number, velocity = 0, onComplete?: () => void) => {
    stopSpring()
    // The common spring solves in pixels, including the velocity on release.
    const travel = isPhone ? Number.parseFloat(panelRef.current?.style.height ?? '1') : WINDOW_TRAVEL_PX
    cancelSpring.current = animateDrawerSpring({
      from: displacement.current * travel,
      to: target * travel,
      velocity,
      onUpdate: (offset) => paintMotion(offset / travel),
      onComplete,
      reducedMotion: window.matchMedia?.(DRAWER_REDUCED_MOTION_QUERY).matches ?? false,
    })
  }, [isPhone, paintMotion, stopSpring])

  useLayoutEffect(() => {
    if (!mounted) return
    const node = panelRef.current
    paintMotion(displacement.current)
    if (open) {
      node?.removeAttribute('aria-hidden')
      settleMotion(0)
    } else {
      node?.setAttribute('aria-hidden', 'true')
      settleMotion(1, closeVelocity.current, () => setPanelHidden(true))
      closeVelocity.current = 0
    }
    return () => {
      stopSpring()
      clearSheetDrag()
    }
  }, [clearSheetDrag, mounted, open, paintMotion, settleMotion, stopSpring])

  useLayoutEffect(() => {
    if (open) panelRef.current?.focus({ preventScroll: true })
    else if (mounted) launcherRef.current?.focus({ preventScroll: true })
  }, [mounted, open])

  function hidePanel(velocity = 0) {
    closeVelocity.current = velocity
    // Blur a composing field before marking the closing drawer inert so the
    // keyboard can dismiss. The layout effect restores launcher focus.
    const focused = document.activeElement
    if (focused instanceof HTMLElement && panelRef.current?.contains(focused)) focused.blur()
    setOpen(false)
  }

  function startSheetDrag(id: number, y: number, time: number, captureTarget?: HTMLElement) {
    if (!open || sheetDrag.current) return null
    stopSpring()
    captureTarget?.setPointerCapture?.(id)
    const active = {
      id,
      captureTarget,
      startY: y,
      startOffset: displacement.current * panel.rect.height,
      lastY: y,
      lastTime: time,
      velocity: 0,
    }
    sheetDrag.current = active
    return active
  }

  function trackSheetPointer(active: SheetDrag, y: number, time: number) {
    const elapsed = time - active.lastTime
    if (elapsed > 0) active.velocity = ((y - active.lastY) * 1000) / elapsed
    active.lastY = y
    active.lastTime = time
  }

  function applySheetDrag(active: SheetDrag, height: number) {
    paintMotion((active.startOffset + active.lastY - active.startY) / height)
  }

  function moveSheetDrag(active: SheetDrag, y: number, time: number) {
    trackSheetPointer(active, y, time)
    if (dragFrame.current) return
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = 0
      const height = Number.parseFloat(panelRef.current?.style.height ?? '1')
      applySheetDrag(active, height)
    })
  }

  function endSheetDrag(active: SheetDrag, y: number, time: number, canceled: boolean) {
    clearSheetDrag()
    if (canceled) {
      settleMotion(0)
      return
    }

    const height = panel.rect.height
    if (y !== active.lastY) trackSheetPointer(active, y, time)
    applySheetDrag(active, height)
    const velocity = time - active.lastTime <= VELOCITY_TIMEOUT_MS ? active.velocity : 0
    const pull = active.lastY - active.startY
    const distance = displacement.current * height
    if (pull > 24 && (distance > Math.min(height * 0.3, 160) || velocity > FLICK_SPEED)) {
      hidePanel(Math.max(0, velocity))
    } else settleMotion(0, velocity)
  }

  const sheetHandlers = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (isDrawerControl(event.target as Element)) return
      startSheetDrag(event.pointerId, event.clientY, event.nativeEvent.timeStamp, event.currentTarget)
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const active = sheetDrag.current
      if (active?.captureTarget === event.currentTarget && active.id === event.pointerId) {
        moveSheetDrag(active, event.clientY, event.nativeEvent.timeStamp)
      }
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => endHandleDrag(event, false),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => endHandleDrag(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => endHandleDrag(event, true),
  }

  function endHandleDrag(event: PointerEvent<HTMLElement>, canceled: boolean) {
    const active = sheetDrag.current
    if (active?.captureTarget === event.currentTarget && active.id === event.pointerId) {
      endSheetDrag(active, event.clientY, event.nativeEvent.timeStamp, canceled)
    }
  }

  const moveBodyDrag = useEffectEvent((intent: BodyDragIntent, y: number, time: number, captureTarget?: HTMLElement) => {
    intent.drag ??= startSheetDrag(intent.id, intent.startY, intent.startTime, captureTarget)
    if (intent.drag && intent.drag === sheetDrag.current) moveSheetDrag(intent.drag, y, time)
  })

  const endBodyDrag = useEffectEvent((intent: BodyDragIntent, y: number, time: number, canceled: boolean) => {
    if (intent.drag && intent.drag === sheetDrag.current) endSheetDrag(intent.drag, y, time, canceled)
  })

  useEffect(() => {
    const panelElement = panelRef.current
    if (!isPhone || !open || !panelElement) return
    const node = panelElement
    let touchIntent: BodyDragIntent | null = null
    let pointerIntent: BodyDragIntent | null = null

    function startIntent(event: Event, id: number, x: number, y: number) {
      const target = event.target
      if (!(target instanceof Element) || target.closest('[data-chat-drag-handle], pre, table')) return null
      if (isDrawerControl(target) || window.getSelection()?.isCollapsed === false) return null
      const scrollers = getDrawerScrollers(target, node)
      if (scrollers.some(el => el.scrollTop > 1)) return null
      return { id, startX: x, startY: y, startTime: event.timeStamp, drag: null }
    }

    function moveIntent(intent: BodyDragIntent, event: Event, x: number, y: number, captureTarget?: HTMLElement) {
      if (!event.cancelable) {
        endBodyDrag(intent, y, event.timeStamp, true)
        return null
      }
      if (!intent.drag) {
        const dx = Math.abs(x - intent.startX)
        const dy = y - intent.startY
        if (Math.max(dx, Math.abs(dy)) < DRAWER_DRAG_SLOP) return intent
        if (dy <= dx || event.timeStamp - intent.startTime > BODY_TOUCH_HOLD_MS || window.getSelection()?.isCollapsed === false) {
          return null
        }
      }
      moveBodyDrag(intent, y, event.timeStamp, captureTarget)
      if (intent.drag) event.preventDefault()
      return intent
    }

    function onTouchStart(event: TouchEvent) {
      if (event.touches.length !== 1) {
        if (touchIntent) endBodyDrag(touchIntent, touchIntent.startY, event.timeStamp, true)
        touchIntent = null
        return
      }
      const touch = event.touches[0]
      touchIntent = startIntent(event, touch.identifier, touch.clientX, touch.clientY)
    }

    function onTouchMove(event: TouchEvent) {
      if (!touchIntent || event.touches.length !== 1) return
      const touch = event.touches[0]
      if (touch.identifier !== touchIntent.id) return
      touchIntent = moveIntent(touchIntent, event, touch.clientX, touch.clientY)
    }

    function onTouchEnd(event: TouchEvent) {
      if (!touchIntent) return
      const touch = Array.from(event.changedTouches).find(t => t.identifier === touchIntent?.id)
      if (!touch) return
      endBodyDrag(touchIntent, touch.clientY, event.timeStamp, event.type === 'touchcancel')
      touchIntent = null
    }

    function onBodyPointerDown(event: globalThis.PointerEvent) {
      if (event.pointerType === 'touch' || event.button !== 0 || pointerIntent?.drag) return
      pointerIntent = startIntent(event, event.pointerId, event.clientX, event.clientY)
    }

    function onBodyPointerMove(event: globalThis.PointerEvent) {
      if (!pointerIntent || event.pointerId !== pointerIntent.id) return
      if (event.buttons === 0) {
        onBodyPointerEnd(event)
        return
      }
      pointerIntent = moveIntent(pointerIntent, event, event.clientX, event.clientY, node)
    }

    function onBodyPointerEnd(event: globalThis.PointerEvent) {
      if (!pointerIntent || event.pointerId !== pointerIntent.id) return
      if (event.type === 'lostpointercapture' && event.target !== node) return
      const intent = pointerIntent
      pointerIntent = null
      endBodyDrag(intent, event.clientY, event.timeStamp, event.type !== 'pointerup')
    }

    // The browser keeps its normal scrolling and selection unless the first
    // intentional move pulls downward from the top of the message list.
    node.addEventListener('touchstart', onTouchStart, { passive: true })
    node.addEventListener('touchmove', onTouchMove, { passive: false })
    node.addEventListener('touchend', onTouchEnd)
    node.addEventListener('touchcancel', onTouchEnd)
    node.addEventListener('pointerdown', onBodyPointerDown)
    node.addEventListener('pointermove', onBodyPointerMove)
    node.addEventListener('pointerup', onBodyPointerEnd)
    node.addEventListener('pointercancel', onBodyPointerEnd)
    node.addEventListener('lostpointercapture', onBodyPointerEnd)
    return () => {
      node.removeEventListener('touchstart', onTouchStart)
      node.removeEventListener('touchmove', onTouchMove)
      node.removeEventListener('touchend', onTouchEnd)
      node.removeEventListener('touchcancel', onTouchEnd)
      node.removeEventListener('pointerdown', onBodyPointerDown)
      node.removeEventListener('pointermove', onBodyPointerMove)
      node.removeEventListener('pointerup', onBodyPointerEnd)
      node.removeEventListener('pointercancel', onBodyPointerEnd)
      node.removeEventListener('lostpointercapture', onBodyPointerEnd)
    }
  }, [isPhone, open])

  const [loading, setLoading] = useState(false)
  const [loadedOnce, setLoadedOnce] = useState(false)
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([])
  const [thread, setThread] = useState<ThreadState>({
    id: null,
    messages: [],
    votes: {},
    key: 0,
  })

  async function openPanel() {
    setOpen(true)
    setMounted(true)
    setPanelHidden(false)
    if (!chatEnabled || loadedOnce || loading) return

    // First open: load the history list and resume the most recent conversation
    // (the bubble equivalent of landing on /chat/<latest>).
    setLoading(true)
    try {
      const convs = await listChatConversations()
      setConversations(convs)
      if (convs[0]) {
        const th = await getChatThread(convs[0].id)
        if (th) {
          setThread((s) => ({ id: th.id, messages: th.messages, votes: th.votes, key: s.key + 1 }))
        }
      }
      setLoadedOnce(true)
    } catch {
      toast.error(localizedNotice(t, 'Could not load conversations. Please try again.'))
    } finally {
      setLoading(false)
    }
  }

  async function selectConversation(id: string) {
    if (id === thread.id) return
    setLoading(true)
    try {
      const th = await getChatThread(id)
      if (th) {
        setThread((s) => ({ id: th.id, messages: th.messages, votes: th.votes, key: s.key + 1 }))
      }
    } catch {
      toast.error(localizedNotice(t, 'Could not load conversations. Please try again.'))
    } finally {
      setLoading(false)
    }
  }

  function newChat() {
    setThread((s) => ({ id: null, messages: [], votes: {}, key: s.key + 1 }))
  }

  async function removeConversation(id: string) {
    // Optimistic removal; the delete cascades messages + votes server-side.
    setConversations((list) => list.filter((c) => c.id !== id))
    if (id === thread.id) newChat()
    await deleteChatConversation(id)
  }

  function onConversationCreated() {
    // Refresh the history menu in the background — the new conversation's title
    // comes from the server (first-message auto-title).
    void listChatConversations().then(setConversations)
  }

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => {
            if (swallowClick.current) { swallowClick.current = false; return }
            panel.place(launcherRef.current?.getBoundingClientRect())
            void openPanel()
          }}
          ref={launcherRef}
          data-shell="chat-launcher"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onPointerCancel}
          aria-label={t('Open chat assistant')}
          data-hide-on-keyboard
          title={t('Drag to move')}
          style={placedStyle}
          className={cn(
            'fixed z-40 [--bubble-edge:1.5rem] lg:[--bubble-edge:2rem]',
            '[--bubble-bottom:6rem] lg:[--bubble-bottom:2rem] bottom-[var(--bubble-bottom)] right-[var(--bubble-edge)]',
            'flex h-12 w-12 items-center justify-center rounded-full',
            'bg-primary text-primary-foreground',
            // touch-none: a finger on the bubble drags it instead of scrolling the page.
            'touch-none select-none [-webkit-touch-callout:none]',
            dragAt
              ? 'scale-110 cursor-grabbing shadow-2xl'
              // Only scale/shadow animate: animating position would slide the bubble
              // from the default corner to its saved spot on every page load.
              : 'cursor-grab shadow-floating-action transition-[transform,box-shadow] hover:scale-105 active:scale-95 motion-reduce:transition-none',
          )}
        >
          <MessageSquare className="pointer-events-none h-5 w-5" aria-hidden="true" />
        </button>
      )}

      {/* The workspace stays visible and usable around this non-modal window. */}
      {mounted && (open || !panelHidden) && (
        <div ref={scrimRef} data-chat-scrim aria-hidden className="pointer-events-none fixed inset-0 z-[59] bg-black/15 lg:hidden" />
      )}

      {mounted && (
        <div
          ref={panelRef}
          data-chat-panel
          role="dialog"
          aria-label="Xtimator AI"
          aria-modal={false}
          tabIndex={-1}
          hidden={!open && panelHidden}
          inert={!open}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.defaultPrevented) {
              event.preventDefault()
              hidePanel()
            }
          }}
          style={panelStyle}
          className={cn(
            'fixed z-[60] min-h-0 min-w-0 flex-col overflow-hidden border border-border bg-background shadow-2xl outline-none',
            isPhone ? 'rounded-t-[28px] rounded-b-none border-x-0 border-b-0' : 'rounded-2xl',
            open || !panelHidden ? 'flex' : 'hidden',
            !open && 'pointer-events-none',
          )}
        >
          {isPhone ? (
            <div
              {...sheetHandlers}
              data-chat-drag-handle
              data-testid="chat-grabber"
              aria-hidden="true"
              className="flex h-6 w-full shrink-0 cursor-grab touch-none select-none items-center justify-center active:cursor-grabbing"
            >
              <span className="h-[5px] w-10 rounded-full bg-foreground/30" />
            </div>
          ) : (
            <button
              type="button"
              aria-label={t('Resize chat height')}
              title={t('Drag to resize. Use arrow keys for smaller adjustments.')}
              {...panel.handlers('top')}
              className="flex h-6 w-full shrink-0 touch-none cursor-ns-resize select-none items-center justify-center hover:bg-muted/60 focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
            >
              <span className="h-1 w-10 rounded-full bg-muted-foreground/35" />
            </button>
          )}
          {/* Dragging and resizing have separate targets; scrolling messages is safe. */}
          <header
            {...(isPhone ? sheetHandlers : panel.handlers('move'))}
            data-chat-drag-handle={isPhone || undefined}
            {...(isPhone ? {} : { tabIndex: 0, 'aria-label': t('Move chat window'), title: t('Drag to move') })}
            className={cn(
              'flex min-w-0 shrink-0 touch-none select-none items-center gap-0.5 border-b border-border px-2 pb-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
              !isPhone && (panel.gestureKind === 'move' ? 'cursor-grabbing' : 'cursor-grab'),
            )}
          >
            <AppIcon logoUrl={logoUrl} className="pointer-events-none mr-1 h-6 w-6 shrink-0" />
            <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-tight sm:text-sm">
              <T text={"Xtimator AI"} />
            </h2>

            {chatEnabled && (
              <>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={newChat}
                  disabled={loading}
                  aria-label={t('New chat')}
                  title={t('New chat')}
                  className="h-10 w-10 shrink-0"
                >
                  <Plus className="h-4 w-4" />
                </Button>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={loading}
                      aria-label={t('Chat history')}
                      title={t('Chat history')}
                      className="h-10 w-10 shrink-0"
                    >
                      <History className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto">
                    {conversations.length === 0 ? (
                      <DropdownMenuItem disabled>{t('No conversations yet.')}</DropdownMenuItem>
                    ) : (
                      conversations.slice(0, 20).map((c) => (
                        <DropdownMenuItem
                          key={c.id}
                          onSelect={() => void selectConversation(c.id)}
                          className={cn('group/item gap-2', thread.id === c.id && 'bg-muted/60')}
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {c.title ?? t('Untitled chat')}
                          </span>
                          <button
                            type="button"
                            aria-label={t('Delete conversation')}
                            onClick={(e) => {
                              e.stopPropagation()
                              e.preventDefault()
                              void removeConversation(c.id)
                            }}
                            className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </DropdownMenuItem>
                      ))
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}

            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => hidePanel()}
              aria-label={t('Minimize chat')}
              title={t('Minimize chat')}
              className="h-10 w-10 shrink-0"
            >
              <Minus className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => hidePanel()}
              aria-label={t('Close chat')}
              title={t('Close chat')}
              className="h-10 w-10 shrink-0"
            >
              <X className="h-4 w-4" />
            </Button>
          </header>

          {/* Body */}
          {!chatEnabled ? (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-4">
              <div className="flex max-w-xs flex-col items-center gap-3 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10">
                  <Sparkles className="h-5 w-5 text-primary" />
                </div>
                <h3 className="text-base font-semibold tracking-tight">
                  {t('In-app chat is a Pro feature')}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {t(
                    'Upgrade to Pro or Business to chat with your AI assistant. Generate estimates, query your data, and ask trade how-to questions without leaving Xtimator.',
                  )}
                </p>
                {!isTwa && (
                  <Button asChild size="sm" className="mt-1">
                    <Link href="/settings/billing">{t('Upgrade your plan')}</Link>
                  </Button>
                )}
              </div>
            </div>
          ) : loading ? (
            <div className="flex flex-1 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <ChatThread
              key={thread.key}
              conversationId={thread.id}
              initialMessages={thread.messages}
              initialVotes={thread.votes}
              embedded
              onConversationCreated={onConversationCreated}
            />
          )}
          {!isPhone && <div className="relative h-3 shrink-0">
            <button
              type="button"
              aria-label={t('Resize chat window')}
              title={t('Drag to resize. Use arrow keys for smaller adjustments.')}
              {...panel.handlers('corner')}
              className="absolute bottom-0 right-0 flex h-6 w-6 touch-none cursor-nwse-resize select-none items-center justify-center rounded-tl-lg text-muted-foreground/60 hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
            >
              <Grip className="h-3 w-3" />
            </button>
          </div>}
        </div>
      )}
    </>
  )
}
