import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { animateDrawerSpring } from '@/lib/ui/drawer-motion'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('animateDrawerSpring', () => {
  it('carries velocity toward the target and arrives there exactly within the frame budget', () => {
    const resting: number[] = []
    const flicked: number[] = []
    const onComplete = vi.fn()
    animateDrawerSpring({ from: 20, to: 250, onUpdate: (position) => resting.push(position) })
    animateDrawerSpring({ from: 20, to: 250, velocity: 2400, onUpdate: (position) => flicked.push(position), onComplete })
    vi.advanceTimersByTime(32)
    expect(flicked[0]).toBeGreaterThan(resting[0])
    expect(flicked[1]).toBeLessThan(250)
    vi.advanceTimersByTime(288)
    expect(flicked.at(-1)).toBe(250)
    expect(resting.at(-1)).toBe(250)
    expect(onComplete).toHaveBeenCalledOnce()
  })

  it('resists overshooting on a fast release', () => {
    const onUpdate = vi.fn<(position: number) => void>()
    animateDrawerSpring({ from: 250, to: 20, velocity: -50_000, onUpdate })
    vi.advanceTimersByTime(320)
    const values = onUpdate.mock.calls.map(([position]) => position)
    expect(values.every((position, i) => position >= 20 && position <= (values[i - 1] ?? 250))).toBe(true)
    expect(values.at(-1)).toBe(20)
  })

  it('cancels all future updates and the completion callback', () => {
    const onUpdate = vi.fn()
    const onComplete = vi.fn()
    const cancel = animateDrawerSpring({ from: 130, to: 0, onUpdate, onComplete })
    vi.advanceTimersByTime(16)
    expect(onUpdate).toHaveBeenCalledOnce()
    cancel()
    vi.advanceTimersByTime(400)
    expect(onUpdate).toHaveBeenCalledOnce()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('completes immediately for reduced motion', () => {
    const onUpdate = vi.fn()
    const onComplete = vi.fn()
    animateDrawerSpring({ from: 120, to: 0, reducedMotion: true, onUpdate, onComplete })
    expect(onUpdate.mock.calls).toEqual([[0]])
    expect(onComplete).toHaveBeenCalledOnce()
  })
})
