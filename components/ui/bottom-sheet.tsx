'use client'

// One bottom sheet for the whole app: a Radix dialog that is a sheet pinned to
// the bottom on phones (< sm) and a centred card from sm up, with a grab handle
// that really drags. Pull the handle or the body at its scroll top and the sheet
// grows taller, up to its max-height, while pinned to the bottom edge. Pull it
// down and it first shrinks to its natural height, then follows the finger
// down. Let go past ~30% of its height,
// or flick it down, and it closes. Otherwise it springs back.
//
// The drag closes through a hidden Radix Close button, so it goes through the
// caller's onOpenChange exactly like the X or Escape: a caller that refuses to
// close (a pending save, a confirm step) keeps the sheet, which springs back.
//
// Pointer moves update the DOM once per frame. A single position covers both
// resizing above the natural height and translating below it.

import * as React from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { X } from 'lucide-react'

import { cn } from '@/lib/utils'
import { DialogContent } from '@/components/ui/dialog'
import {
  animateDrawerSpring,
  DRAWER_DRAG_SLOP,
  DRAWER_REDUCED_MOTION_QUERY,
  getDrawerScrollers,
  isDrawerControl,
} from '@/lib/ui/drawer-motion'

/** Surface shared by every bottom sheet (no glass: blur inside a tall
 *  scrolling surface froze phones). */
export const BOTTOM_SHEET_SURFACE =
  'flex flex-col gap-0 overflow-hidden border-border bg-background p-0 backdrop-blur-none'

/** Phones: full width, pinned to the bottom, square bottom corners, safe area,
 *  slides up on open. */
export const BOTTOM_SHEET_PHONE =
  'top-auto bottom-0 left-0 max-h-[92dvh] w-full max-w-none translate-x-0 translate-y-0 rounded-t-[28px] rounded-b-none pb-[env(safe-area-inset-bottom)]'

/** sm and up: centred card. The caller adds its own sm:max-w-[…]. */
export const BOTTOM_SHEET_DESKTOP =
  'sm:top-[50%] sm:bottom-auto sm:left-[50%] sm:max-h-[85dvh] sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-[28px] sm:pb-0'

const PHONE_QUERY = '(max-width: 639px)'

type BottomSheetContentProps = React.ComponentProps<typeof DialogContent> & {
  /** Desktop width, e.g. "sm:max-w-[560px]". */
  desktopClassName?: string
}

/**
 * Drop-in for DialogContent: bottom sheet on phones, centred card from sm up,
 * with the drag handle on top. Mark the header `data-sheet-drag` to give it
 * the handle's direct drag behavior.
 */
export function BottomSheetContent({
  className,
  desktopClassName = 'sm:max-w-[480px]',
  children,
  ...props
}: BottomSheetContentProps) {
  return (
    <DialogContent
      showCloseButton={false}
      data-bottom-sheet=""
      className={cn(BOTTOM_SHEET_SURFACE, BOTTOM_SHEET_PHONE, BOTTOM_SHEET_DESKTOP, desktopClassName, className)}
      {...props}
    >
      <SheetGrabber />
      {children}
    </DialogContent>
  )
}

/**
 * The round X used in every bottom-sheet header: 40px hit area, 36px visual.
 * Closes through Radix, so it goes through the caller's onOpenChange like
 * Escape or the drag (a caller that refuses to close keeps the sheet).
 * The fill is a translucent foreground with a hairline ring, so it stands out
 * on any sheet surface in both themes (bg-muted all but vanished on the dark
 * nx-surface).
 */
export function BottomSheetCloseButton({
  label,
  className,
  disabled,
}: {
  label: string
  className?: string
  disabled?: boolean
}) {
  return (
    <DialogPrimitive.Close
      aria-label={label}
      disabled={disabled}
      data-sheet-close=""
      className={cn(
        'group flex size-10 shrink-0 items-center justify-center rounded-full focus:outline-none disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
    >
      <span className="flex size-9 items-center justify-center rounded-full bg-foreground/10 text-foreground/80 ring-1 ring-inset ring-foreground/10 transition-colors group-hover:bg-foreground/15 group-hover:text-foreground group-active:bg-foreground/20 group-focus-visible:ring-2 group-focus-visible:ring-ring">
        <X className="h-4 w-4" />
      </span>
    </DialogPrimitive.Close>
  )
}

/**
 * The grab handle (phones only). Works inside any Radix Dialog or Sheet
 * content: it drags the nearest [role="dialog"] and closes it through Radix.
 */
export function SheetGrabber({ className, alwaysVisible = false }: { className?: string; alwaysVisible?: boolean }) {
  const zoneRef = React.useRef<HTMLDivElement>(null)
  const closeRef = React.useRef<HTMLButtonElement>(null)
  useSheetDrag(zoneRef, closeRef)

  return (
    <>
      <div
        ref={zoneRef}
        data-sheet-drag=""
        data-sheet-grabber=""
        data-testid="sheet-grabber"
        aria-hidden="true"
        // A full-width, 24px-tall strip is the target; the bar is what shows.
        className={cn(
          'flex h-6 w-full shrink-0 cursor-grab touch-none items-center justify-center active:cursor-grabbing',
          !alwaysVisible && 'sm:hidden',
          className,
        )}
      >
        <span className="h-[5px] w-10 rounded-full bg-foreground/30" />
      </div>
      <DialogPrimitive.Close ref={closeRef} tabIndex={-1} aria-hidden="true" className="hidden" />
    </>
  )
}


const FLICK_SPEED = 500 // pixels per second
const VELOCITY_WINDOW_MS = 80

type DragInput = { source: 'pointer' | 'touch'; id: number }
type BodyStart = DragInput & { target: Element; x: number; y: number; time: number }

function getAnimatedOffset(sheet: HTMLElement) {
  const transform = window.getComputedStyle(sheet).transform
  const matrix = transform.match(/^matrix(3d)?\((.+)\)$/)
  if (!matrix) return 0
  const y = Number(matrix[2].split(',')[matrix[1] ? 13 : 5])
  return Number.isFinite(y) ? Math.max(0, y) : 0
}

/**
 * Position is the distance of the sheet's top from its natural resting point.
 * Negative positions expand from the bottom edge. Positive positions slide
 * the natural-height sheet down. That shared coordinate keeps the gesture
 * continuous across the natural height and when a settling spring is grabbed.
 */
function useSheetDrag(
  zoneRef: React.RefObject<HTMLDivElement | null>,
  closeRef: React.RefObject<HTMLButtonElement | null>,
) {
  React.useEffect(() => {
    const node = zoneRef.current?.closest<HTMLElement>('[role="dialog"]')
    if (!node || typeof window.matchMedia !== 'function') return
    const sheet = node
    const phone = window.matchMedia(PHONE_QUERY)
    const reduceMotion = window.matchMedia(DRAWER_REDUCED_MOTION_QUERY)
    const viewport = window.visualViewport

    let input: DragInput | null = null
    let bodyStart: BodyStart | null = null
    let bodyScroller: HTMLElement | null = null
    let startY = 0
    let startPosition = 0
    let lastY = 0
    let lastTime = 0
    let velocity = 0
    let natural = 0
    let cap = 0
    let position = 0
    let offset = 0
    let pendingPosition = 0
    let pendingScroll = 0
    let scrollAtCap = false
    let dragFrame: number | null = null
    let settleTarget: number | null = null
    let cancelSpring: (() => void) | null = null

    const isOpen = () => sheet.dataset.state === 'open'
    const readHeight = () => sheet.getBoundingClientRect().height || sheet.offsetHeight
    const currentOffset = () => sheet.hasAttribute('data-drawer-interacted') ? offset : getAnimatedOffset(sheet)
    const hasSelection = () => window.getSelection()?.isCollapsed === false

    function owns(source: DragInput['source'], id: number) {
      return input?.source === source && input.id === id
    }

    function clearHeight() {
      sheet.style.removeProperty('--sheet-h')
      sheet.removeAttribute('data-sheet-resized')
    }

    function applyOffset(next: number) {
      offset = next
      if (offset > 0) {
        sheet.style.transform = 'translate3d(0, ' + offset + 'px, 0)'
        sheet.style.setProperty('--drawer-dismiss-offset', offset + 'px')
      } else {
        sheet.style.removeProperty('transform')
        sheet.style.removeProperty('--drawer-dismiss-offset')
      }
    }

    function applyPosition(next: number) {
      position = next
      if (position < 0) {
        sheet.style.setProperty('--sheet-h', natural - position + 'px')
        sheet.setAttribute('data-sheet-resized', '')
      } else {
        clearHeight()
      }
      applyOffset(Math.max(0, position))
    }

    /** Measure the content without its user-set minimum, before the next paint. */
    function measureNatural() {
      const resized = sheet.hasAttribute('data-sheet-resized')
      if (resized) sheet.removeAttribute('data-sheet-resized')
      const height = readHeight()
      if (resized) sheet.setAttribute('data-sheet-resized', '')
      return height
    }

    function measureCap() {
      const maxHeight = window.getComputedStyle(sheet).maxHeight
      return maxHeight.endsWith('px') ? Number.parseFloat(maxHeight) : window.innerHeight
    }

    function cancelDragFrame() {
      if (dragFrame !== null) window.cancelAnimationFrame(dragFrame)
      dragFrame = null
    }

    function stopSpring() {
      cancelSpring?.()
      cancelSpring = null
      settleTarget = null
    }

    function settle(to: number, releaseVelocity = 0) {
      if (!isOpen() || !sheet.isConnected) return
      settleTarget = to
      const cancel = animateDrawerSpring({
        from: position,
        to,
        velocity: releaseVelocity,
        reducedMotion: reduceMotion.matches,
        onUpdate: (next) => { if (isOpen()) applyPosition(next) },
        onComplete: () => {
          cancelSpring = null
          settleTarget = null
        },
      })
      if (settleTarget !== null) cancelSpring = cancel
    }

    function releaseInput() {
      const released = input
      input = null
      if (released?.source !== 'pointer') return
      try {
        if (sheet.hasPointerCapture?.(released.id)) sheet.releasePointerCapture(released.id)
      } catch { /* capture is already gone */ }
    }

    function stopMotion() {
      bodyStart = null
      releaseInput()
      cancelDragFrame()
      stopSpring()
    }

    function resetPosition() {
      applyPosition(0)
      sheet.removeAttribute('data-drawer-interacted')
    }

    function begin(nextInput: DragInput, y: number, time: number, scroller: HTMLElement | null = null) {
      stopSpring()
      const animatedOffset = currentOffset()
      const renderedHeight = readHeight()
      natural = measureNatural()
      cap = Math.max(natural, measureCap())
      startPosition = position = pendingPosition = natural - renderedHeight + animatedOffset
      startY = lastY = y
      lastTime = time
      velocity = 0
      input = nextInput
      bodyStart = null
      bodyScroller = scroller
      pendingScroll = 0
      scrollAtCap = false

      // Stop the CSS entrance only after sampling where it is currently drawn.
      sheet.setAttribute('data-drawer-interacted', '')
      applyOffset(animatedOffset)
      if (nextInput.source === 'pointer') {
        try {
          sheet.setPointerCapture?.(nextInput.id)
        } catch { /* window listeners still track the pointer */ }
      }
    }

    function canStart(target: EventTarget | null): target is Element {
      return phone.matches && isOpen() && input === null && bodyStart === null &&
        target instanceof Element && target.closest('[role="dialog"]') === sheet && !isDrawerControl(target)
    }

    function fromHeader(target: Element) {
      const area = target.closest('[data-sheet-drag]')
      return area !== null && sheet.contains(area)
    }

    function onDown(event: PointerEvent) {
      if (event.button !== 0 || !canStart(event.target)) return
      const pointer = { source: 'pointer' as const, id: event.pointerId }
      if (fromHeader(event.target)) begin(pointer, event.clientY, event.timeStamp)
      else if (event.pointerType !== 'touch' && !hasSelection()) {
        bodyStart = { ...pointer, target: event.target, x: event.clientX, y: event.clientY, time: event.timeStamp }
      }
    }

    function takeBody(source: DragInput['source'], id: number, x: number, y: number, cancelable: boolean) {
      const start = bodyStart
      if (!start || start.source !== source || start.id !== id) return false
      const dx = Math.abs(x - start.x)
      const dy = y - start.y
      if (Math.max(dx, Math.abs(dy)) < DRAWER_DRAG_SLOP) return false

      bodyStart = null
      if (!cancelable || dx >= Math.abs(dy) || hasSelection()) return false
      const scrollers = getDrawerScrollers(start.target, sheet)
      if (scrollers.some((scroller) => scroller.scrollTop > 1)) return false
      if (dy < 0 && currentOffset() === 0 && readHeight() >= measureCap() - 0.5) return false

      begin(start, start.y, start.time, scrollers[0])
      return true
    }

    function track(y: number, time: number) {
      const elapsed = time - lastTime
      if (elapsed > 0) {
        const speed = (y - lastY) * 1000 / elapsed
        const weight = Math.min(1, elapsed / 40)
        velocity += (speed - velocity) * weight
      }
      lastY = y
      lastTime = time
      const wanted = startPosition + y - startY
      pendingPosition = Math.max(natural - cap, wanted)
      pendingScroll = Math.max(0, natural - cap - wanted)
    }

    function applyPending() {
      applyPosition(pendingPosition)
      // This touch already owns the drag. At the cap the remaining movement
      // scrolls its original ancestor; a later touch can scroll natively.
      if (bodyScroller && (pendingScroll > 0 || scrollAtCap)) {
        bodyScroller.scrollTop = pendingScroll
        scrollAtCap = pendingScroll > 0
      }
    }

    function move(y: number, time: number) {
      track(y, time)
      if (dragFrame !== null) return
      dragFrame = window.requestAnimationFrame(() => {
        dragFrame = null
        if (isOpen()) applyPending()
      })
    }

    function onMove(event: PointerEvent) {
      if (!owns('pointer', event.pointerId) && !takeBody('pointer', event.pointerId, event.clientX, event.clientY, event.cancelable)) return
      if (Math.abs(event.clientY - startY) > 2) event.preventDefault()
      move(event.clientY, event.timeStamp)
    }

    function finish(y: number, time: number) {
      const movedAtRelease = y !== lastY
      if (movedAtRelease) track(y, time)
      const idle = Math.max(0, time - lastTime)
      const releaseVelocity = velocity * Math.max(0, 1 - idle / VELOCITY_WINDOW_MS)
      releaseInput()
      const hasPendingMove = dragFrame !== null || movedAtRelease
      cancelDragFrame()
      if (!isOpen()) return
      if (hasPendingMove) applyPending()
      if (scrollAtCap) return

      if (position > 0) {
        const threshold = Math.min(natural * 0.3, 180)
        const shouldClose = y - startY > 2 &&
          (position > threshold || (releaseVelocity > FLICK_SPEED && position > 24))
        if (shouldClose) closeRef.current?.click()
        // A controlled caller may keep the sheet open. Start the return spring
        // right away, and stop it if Radix commits the close before the next frame.
        settle(0, releaseVelocity)
      } else if (releaseVelocity < -FLICK_SPEED && position > natural - cap) {
        settle(natural - cap, releaseVelocity)
      } else if (releaseVelocity > FLICK_SPEED && position < 0) {
        settle(0, releaseVelocity)
      }
    }

    function onUp(event: PointerEvent) {
      if (bodyStart?.source === 'pointer' && bodyStart.id === event.pointerId) bodyStart = null
      if (owns('pointer', event.pointerId)) finish(event.clientY, event.timeStamp)
    }

    function cancelDrag() {
      releaseInput()
      const hasPendingMove = dragFrame !== null
      cancelDragFrame()
      if (!isOpen()) return
      if (hasPendingMove) applyPending()
      if (position > 0) settle(0)
    }

    function onCancel(event: PointerEvent) {
      if (bodyStart?.source === 'pointer' && bodyStart.id === event.pointerId) bodyStart = null
      if (owns('pointer', event.pointerId)) cancelDrag()
    }

    function onTouchStart(event: TouchEvent) {
      if (event.touches.length !== 1) {
        if (bodyStart?.source === 'touch') bodyStart = null
        if (input?.source === 'touch') cancelDrag()
        return
      }
      if (!canStart(event.target) || fromHeader(event.target) || hasSelection()) return
      const touch = event.changedTouches[0]
      if (!touch) return
      bodyStart = {
        source: 'touch', id: touch.identifier, target: event.target,
        x: touch.clientX, y: touch.clientY, time: event.timeStamp,
      }
    }

    function changedTouch(event: TouchEvent) {
      const tracked = input ?? bodyStart
      if (tracked?.source !== 'touch') return
      for (let i = 0; i < event.changedTouches.length; i++) {
        const touch = event.changedTouches[i]
        if (touch.identifier === tracked.id) return touch
      }
    }

    function onTouchMove(event: TouchEvent) {
      const touch = changedTouch(event)
      if (!touch) return
      if (!owns('touch', touch.identifier) && !takeBody('touch', touch.identifier, touch.clientX, touch.clientY, event.cancelable)) return
      if (!event.cancelable) {
        cancelDrag()
        return
      }
      event.preventDefault()
      move(touch.clientY, event.timeStamp)
    }

    function onTouchEnd(event: TouchEvent) {
      const touch = changedTouch(event)
      if (!touch) return
      bodyStart = null
      if (!owns('touch', touch.identifier)) return
      if (event.type === 'touchcancel') {
        cancelDrag()
        return
      }
      if (event.cancelable) event.preventDefault()
      finish(touch.clientY, event.timeStamp)
    }

    function onViewportResize() {
      if (input === null && bodyStart === null && settleTarget === null) return
      stopMotion()
      // The CSS cap follows the keyboard and viewport while retaining the
      // placed height. In-flight gestures must remeasure on their next grab.
      if (isOpen() && position > 0) applyPosition(0)
    }

    function onBreakpointChange() {
      if (phone.matches) return
      stopMotion()
      if (isOpen()) resetPosition()
    }

    function onMotionPreferenceChange() {
      if (!reduceMotion.matches || settleTarget === null) return
      const target = settleTarget
      stopSpring()
      if (isOpen()) applyPosition(target)
    }

    function observeMediaQuery(query: MediaQueryList, onChange: () => void) {
      if (typeof query.addEventListener === 'function') {
        query.addEventListener('change', onChange)
        return () => query.removeEventListener('change', onChange)
      }
      query.addListener?.(onChange)
      return () => query.removeListener?.(onChange)
    }

    const observer = new MutationObserver(() => {
      stopMotion()
      if (isOpen()) resetPosition()
    })
    observer.observe(sheet, { attributes: true, attributeFilter: ['data-state'] })

    sheet.addEventListener('pointerdown', onDown)
    sheet.addEventListener('lostpointercapture', onCancel)
    sheet.addEventListener('touchstart', onTouchStart, { passive: true })
    sheet.addEventListener('touchmove', onTouchMove, { passive: false })
    sheet.addEventListener('touchend', onTouchEnd)
    sheet.addEventListener('touchcancel', onTouchEnd)
    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('resize', onViewportResize)
    window.addEventListener('blur', onViewportResize)
    viewport?.addEventListener('resize', onViewportResize)
    const stopBreakpointObservation = observeMediaQuery(phone, onBreakpointChange)
    const stopMotionPreferenceObservation = observeMediaQuery(reduceMotion, onMotionPreferenceChange)
    return () => {
      stopMotion()
      observer.disconnect()
      sheet.removeEventListener('pointerdown', onDown)
      sheet.removeEventListener('lostpointercapture', onCancel)
      sheet.removeEventListener('touchstart', onTouchStart)
      sheet.removeEventListener('touchmove', onTouchMove)
      sheet.removeEventListener('touchend', onTouchEnd)
      sheet.removeEventListener('touchcancel', onTouchEnd)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('resize', onViewportResize)
      window.removeEventListener('blur', onViewportResize)
      viewport?.removeEventListener('resize', onViewportResize)
      stopBreakpointObservation()
      stopMotionPreferenceObservation()
      // Radix can keep the surface mounted for the exit CSS animation after
      // the grabber's subtree unmounts. Leave its starting offset in place.
      if (isOpen() && position > 0) applyPosition(0)
    }
  }, [zoneRef, closeRef])
}
