export const DRAWER_REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
export const DRAWER_DRAG_SLOP = 6

const INTERACTIVE = [
  'button', 'a', 'input', 'textarea', 'select', 'label', 'summary',
  '[role="button"]', '[role="link"]', '[role="combobox"]', '[role="switch"]',
  '[role="radio"]', '[role="checkbox"]', '[role="slider"]', '[role="spinbutton"]',
  '[role="menuitem"]', '[role="option"]', '[role="tab"]', '[role="textbox"]',
  '[contenteditable]:not([contenteditable="false"])', '[data-no-drawer-drag]',
].join(', ')

export function isDrawerControl(target: Element): boolean {
  return target.closest(INTERACTIVE) !== null
}

/** Scrollable ancestors of a gesture target, nearest first. */
export function getDrawerScrollers(target: Element, surface: HTMLElement): HTMLElement[] {
  const scrollers: HTMLElement[] = []
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight + 1) {
      const style = window.getComputedStyle(node)
      if (/^(auto|scroll|overlay)$/.test(style.overflowY || style.overflow)) scrollers.push(node)
    }
    if (node === surface) break
  }
  return scrollers
}

const MAX_SETTLE_MS = 300
const SPRING_FREQUENCY = 30 // radians per second
const SNAP_DISTANCE = 0.25 // pixels

type DrawerSpring = {
  from: number
  to: number
  velocity?: number // pixels per second, in the same direction as position
  onUpdate: (position: number) => void
  onComplete?: () => void
  reducedMotion?: boolean
}

/** A critically damped spring, evaluated in absolute time so dropped frames
 *  do not prolong it. Motion toward the target inherits the release velocity. */
export function animateDrawerSpring({ from, to, velocity = 0, onUpdate, onComplete, reducedMotion }: DrawerSpring): () => void {
  const distance = Math.abs(to - from)
  if (reducedMotion || distance <= SNAP_DISTANCE || typeof window.requestAnimationFrame !== 'function') {
    onUpdate(to)
    onComplete?.()
    return () => {}
  }

  const direction = Math.sign(to - from)
  // Bound the initial speed so the spring moves monotonically toward its target.
  const speed = Math.max(0, Math.min(velocity * direction, SPRING_FREQUENCY * distance))
  const startedAt = window.performance.now()
  let frame = window.requestAnimationFrame(update)
  let cancelled = false

  function update(now: number) {
    const elapsed = Math.max(0, now - startedAt)
    const seconds = elapsed / 1000
    const remaining = (distance + (SPRING_FREQUENCY * distance - speed) * seconds) * Math.exp(-SPRING_FREQUENCY * seconds)
    const finished = elapsed >= MAX_SETTLE_MS || remaining <= SNAP_DISTANCE
    onUpdate(finished ? to : to - direction * remaining)
    if (cancelled) return
    if (finished) onComplete?.()
    else frame = window.requestAnimationFrame(update)
  }

  return () => {
    cancelled = true
    window.cancelAnimationFrame(frame)
  }
}
