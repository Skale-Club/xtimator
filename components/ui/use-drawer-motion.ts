'use client'

import * as React from 'react'
import { Dialog } from 'radix-ui'

type ContentProps = React.ComponentProps<typeof Dialog.Content>
type MotionProps = Pick<ContentProps, 'ref' | 'onClickCapture' | 'onEscapeKeyDown' | 'onPointerDownOutside' | 'onAnimationStart' | 'onAnimationEnd'>

/** Continue a dismissal from the frame currently on screen, including when a
 * button or Escape interrupts the entrance before it reaches its resting point. */
export function useDrawerMotion(props: MotionProps): MotionProps {
  const surface = React.useRef<HTMLDivElement | null>(null)
  const frame = React.useRef<number | null>(null)
  const externalRef = props.ref
  const ref = React.useCallback((node: HTMLDivElement | null) => {
    surface.current = node
    if (typeof externalRef === 'function') return externalRef(node)
    if (externalRef) externalRef.current = node
  }, [externalRef])

  function snapshot() {
    const node = surface.current
    if (!node || !(node.hasAttribute('data-bottom-sheet') || node.dataset.slot === 'sheet-content')) return
    // The gesture controller already publishes its exact offset each frame.
    if (node.hasAttribute('data-drawer-interacted')) return
    const style = getComputedStyle(node)
    const matrix = style.transform.match(/^matrix(3d)?\((.+)\)$/)
    const values = matrix?.[2].split(',').map(Number)
    const x = values?.[matrix?.[1] ? 12 : 4] ?? 0
    const y = values?.[matrix?.[1] ? 13 : 5] ?? 0
    node.style.setProperty('--drawer-dismiss-x', `${x}px`)
    node.style.setProperty('--drawer-dismiss-offset', `${y}px`)
    node.style.setProperty('--drawer-dismiss-scale', String(values?.[0] ?? 1))
    node.style.setProperty('--drawer-dismiss-opacity', style.opacity)
    const overlay = node.previousElementSibling
    if (overlay instanceof HTMLElement && overlay.dataset.slot?.endsWith('overlay')) {
      overlay.style.setProperty('--drawer-dismiss-opacity', getComputedStyle(overlay).opacity)
    }
  }

  function clearSnapshot(node: HTMLElement) {
    if (node.hasAttribute('data-drawer-interacted')) return
    for (const name of ['x', 'offset', 'scale', 'opacity']) node.style.removeProperty(`--drawer-dismiss-${name}`)
    const overlay = node.previousElementSibling
    if (overlay instanceof HTMLElement) overlay.style.removeProperty('--drawer-dismiss-opacity')
  }

  React.useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current) }, [])

  return {
    ref,
    onClickCapture(event) { snapshot(); props.onClickCapture?.(event) },
    onEscapeKeyDown(event) { snapshot(); props.onEscapeKeyDown?.(event) },
    onPointerDownOutside(event) { snapshot(); props.onPointerDownOutside?.(event) },
    onAnimationStart(event) {
      props.onAnimationStart?.(event)
      if (event.target !== event.currentTarget || event.currentTarget.dataset.state !== 'open') return
      if (!event.currentTarget.hasAttribute('data-bottom-sheet') && event.currentTarget.dataset.slot !== 'sheet-content') return
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      const tick = () => {
        frame.current = null
        const node = surface.current
        if (node?.dataset.state !== 'open' || node.hasAttribute('data-drawer-interacted')) return
        if (!node.getAnimations?.().some(animation => animation.playState === 'running')) {
          clearSnapshot(node)
          return
        }
        snapshot()
        frame.current = requestAnimationFrame(tick)
      }
      tick()
    },
    onAnimationEnd(event) {
      props.onAnimationEnd?.(event)
      if (event.target !== event.currentTarget || event.currentTarget.dataset.state !== 'open') return
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
      clearSnapshot(event.currentTarget)
    },
  }
}
