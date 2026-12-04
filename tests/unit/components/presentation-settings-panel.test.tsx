import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { PresentationSettings } from '@/lib/estimate/presentation-settings'

// Wave 4 (162-04) — DOCUX-01 PresentationSettingsPanel real assertions
// replacing the Wave 0 placeholder scaffolds. Every test targets the panel
// exported from `components/workspace/estimate/presentation-settings-panel.tsx`
// (Popover ≥768px / Sheet <768px branch, three control groups, GUARD-03).

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/lib/i18n/use-translation', () => ({
  useTranslation: () => ({ t: (s: string) => s, language: 'en' }),
}))

// matchMedia mock — the panel's useIsDesktop hook reads
// window.matchMedia('(min-width: 768px)') on mount to pick Popover vs Sheet.
function mockMatchMedia(isDesktop: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(min-width: 768px)' ? isDesktop : false,
      media: query,
      onchange: null,
      addListener: vi.fn(), // deprecated but stubbed for safety
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

beforeEach(() => {
  cleanup()
  mockMatchMedia(true) // default to desktop; individual tests override
})

// ---------------------------------------------------------------------------
// Dynamic import — after the mocks are hoisted the component still resolves
// its `useTranslation` binding through the vi.mock table above.
// ---------------------------------------------------------------------------

async function loadPanel() {
  const mod = await import(
    '@/components/workspace/estimate/presentation-settings-panel'
  )
  return mod.PresentationSettingsPanel
}

interface RenderOpts {
  settings?: PresentationSettings | null
  onChange?: (next: PresentationSettings) => void
  defaultTaxRate?: number
  estimateSentOrViewed?: boolean
  open?: boolean
  clientSlot?: ReactNode
  hasCompanyTerms?: boolean
  hasValidUntil?: boolean
  readOnly?: boolean
  onOpenStatus?: () => void
}

async function renderPanel(opts: RenderOpts = {}) {
  const Panel = await loadPanel()
  const onChange = opts.onChange ?? vi.fn()
  const onOpenChange = vi.fn()
  const result = render(
    <Panel
      open={opts.open ?? true}
      onOpenChange={onOpenChange}
      settings={opts.settings ?? null}
      onChange={onChange}
      defaultTaxRate={opts.defaultTaxRate}
      estimateSentOrViewed={opts.estimateSentOrViewed ?? false}
      clientSlot={opts.clientSlot}
      hasCompanyTerms={opts.hasCompanyTerms}
      hasValidUntil={opts.hasValidUntil}
      readOnly={opts.readOnly}
      onOpenStatus={opts.onOpenStatus}
    />,
  )
  return { ...result, onChange, onOpenChange }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

it.each([false, true])('opens estimate status from Options even when editing is blocked (desktop %s)', async (isDesktop) => {
  mockMatchMedia(isDesktop)
  const onOpenStatus = vi.fn()
  await renderPanel({ readOnly: true, onOpenStatus })
  fireEvent.click(screen.getByRole('button', { name: 'Estimate status' }))
  expect(onOpenStatus).toHaveBeenCalledOnce()
})

// The Link-Client affordance moved out of the floating action pill (which was
// wide enough to overflow the preview horizontally) and into this panel.
describe('PresentationSettingsPanel — client slot', () => {
  it('renders the client slot under a "Client" legend when one is passed', async () => {
    await renderPanel({
      clientSlot: <button data-testid="link-client">Link Client</button>,
    })
    expect(screen.getByTestId('link-client')).toBeTruthy()
    expect(screen.getByText('Client')).toBeTruthy()
  })

  it('renders no Client section at all when the slot is omitted (client already linked)', async () => {
    await renderPanel()
    expect(screen.queryByText('Client')).toBeNull()
  })

  it('puts the client slot ABOVE the Pricing controls', async () => {
    await renderPanel({
      clientSlot: <button data-testid="link-client">Link Client</button>,
    })
    const slot = screen.getByTestId('link-client')
    const pricing = screen.getByText('Pricing')
    expect(
      slot.compareDocumentPosition(pricing) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('PresentationSettingsPanel (DOCUX-01)', () => {
  it('responsive branch — renders Popover when window matches (min-width: 768px)', async () => {
    mockMatchMedia(true)
    await renderPanel()
    // The Radix Popover primitive uses a portal + data-slot="popover-content"
    // when open. Sheet portal exposes data-slot="sheet-content" instead.
    const popover = document.querySelector('[data-slot="popover-content"]')
    const sheet = document.querySelector('[data-slot="sheet-content"]')
    expect(popover).not.toBeNull()
    expect(sheet).toBeNull()
  })

  it('responsive branch — renders the app bottom sheet when window is <768px', async () => {
    mockMatchMedia(false)
    await renderPanel()
    const popover = document.querySelector('[data-slot="popover-content"]')
    const sheet = document.querySelector('[data-slot="dialog-content"][data-bottom-sheet]')
    expect(sheet).not.toBeNull()
    expect(popover).toBeNull()
    // Pinned to the bottom edge on phones, with a real drag handle and a titled header.
    expect(sheet!.className).toContain('bottom-0')
    expect(screen.getByTestId('sheet-grabber')).toBeTruthy()
    expect(screen.getByText('Estimate options')).toBeTruthy()
  })

  it('dispatches UPDATE_PRESENTATION_SETTINGS on section-visibility Switch toggle', async () => {
    const onChange = vi.fn()
    await renderPanel({
      settings: { sections: { summary: true } },
      onChange,
    })
    // Summary section switch — labelled by "Summary" text
    const summarySwitch = document.querySelector<HTMLButtonElement>(
      '#section-summary',
    )
    expect(summarySwitch).not.toBeNull()
    fireEvent.click(summarySwitch!)
    expect(onChange).toHaveBeenCalledTimes(1)
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    expect(payload.sections?.summary).toBe(false)
  })

  it('dispatches UPDATE_PRESENTATION_SETTINGS on Tax mode RadioGroup change', async () => {
    const onChange = vi.fn()
    await renderPanel({ settings: { tax: { mode: 'default' } }, onChange })
    const customRadio = document.getElementById(
      'tax-custom',
    ) as HTMLButtonElement | null
    expect(customRadio).not.toBeNull()
    fireEvent.click(customRadio!)
    expect(onChange).toHaveBeenCalled()
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    expect(payload.tax?.mode).toBe('custom')
  })

  it('dispatches UPDATE_PRESENTATION_SETTINGS on Discount mode RadioGroup change', async () => {
    const onChange = vi.fn()
    await renderPanel({ settings: null, onChange })
    const percentRadio = document.getElementById(
      'disc-percent',
    ) as HTMLButtonElement | null
    expect(percentRadio).not.toBeNull()
    fireEvent.click(percentRadio!)
    expect(onChange).toHaveBeenCalled()
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    expect(payload.discount?.enabled).toBe(true)
    expect(payload.discount?.type).toBe('percent')
  })

  it('dispatches UPDATE_PRESENTATION_SETTINGS on Deposit mode RadioGroup change', async () => {
    const onChange = vi.fn()
    await renderPanel({ settings: null, onChange })
    const amountRadio = document.getElementById(
      'dep-amount',
    ) as HTMLButtonElement | null
    expect(amountRadio).not.toBeNull()
    fireEvent.click(amountRadio!)
    expect(onChange).toHaveBeenCalled()
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    expect(payload.deposit?.enabled).toBe(true)
    expect(payload.deposit?.type).toBe('amount')
  })

  it('never dispatches UPDATE_TAX_RATE / UPDATE_DISCOUNT / UPDATE_DEPOSIT (GUARD-03 runtime check)', async () => {
    const onChange = vi.fn()
    await renderPanel({ settings: null, onChange })
    // Fire every toggleable control we can reach; assert every onChange
    // payload is a plain PresentationSettings object (no `type` field, no
    // reducer-action shape). GUARD-03: the panel writes only through
    // UPDATE_PRESENTATION_SETTINGS at the caller boundary.
    fireEvent.click(document.getElementById('tax-custom')!)
    fireEvent.click(document.getElementById('disc-percent')!)
    fireEvent.click(document.getElementById('dep-amount')!)
    fireEvent.click(document.getElementById('section-summary')!)
    for (const call of onChange.mock.calls) {
      const arg = call[0]
      expect(typeof arg).toBe('object')
      // A reducer action would carry `type: 'UPDATE_TAX_RATE'|...`; we
      // must NEVER see any of those literal strings anywhere in the payload.
      const flat = JSON.stringify(arg)
      expect(flat).not.toMatch(/UPDATE_TAX_RATE/)
      expect(flat).not.toMatch(/UPDATE_DISCOUNT/)
      expect(flat).not.toMatch(/UPDATE_DEPOSIT/)
    }
  })

  it('sent or viewed note — renders one muted line (no amber box) when estimateSentOrViewed=true', async () => {
    await renderPanel({ estimateSentOrViewed: true })
    const note = screen.getByTestId('presentation-seen-note')
    expect(note.textContent).toMatch(/already seen/i)
    expect(note.className).not.toMatch(/amber|border/)
  })

  it('sent or viewed note — hidden when estimateSentOrViewed=false', async () => {
    await renderPanel({ estimateSentOrViewed: false })
    expect(screen.queryByTestId('presentation-seen-note')).toBeNull()
  })

  it('Tax mode "off" writes { tax: { mode: "off", preservedRate: <current> } } — never mutates tax_rate to 0', async () => {
    const onChange = vi.fn()
    await renderPanel({
      settings: { tax: { mode: 'default' } },
      defaultTaxRate: 0.0725,
      onChange,
    })
    const offRadio = document.getElementById(
      'tax-off',
    ) as HTMLButtonElement | null
    expect(offRadio).not.toBeNull()
    fireEvent.click(offRadio!)
    expect(onChange).toHaveBeenCalled()
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    expect(payload.tax?.mode).toBe('off')
    expect(payload.tax?.preservedRate).toBe(0.0725)
  })

  it('section visibility toggle preserves other section states (immutable merge)', async () => {
    const onChange = vi.fn()
    await renderPanel({
      settings: {
        sections: { summary: false, notes: false, timeline: true },
      },
      onChange,
    })
    const timelineSwitch = document.getElementById(
      'section-timeline',
    ) as HTMLButtonElement | null
    expect(timelineSwitch).not.toBeNull()
    fireEvent.click(timelineSwitch!)
    expect(onChange).toHaveBeenCalledTimes(1)
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    // Timeline flipped, but summary/notes must survive the immutable merge.
    expect(payload.sections?.timeline).toBe(false)
    expect(payload.sections?.summary).toBe(false)
    expect(payload.sections?.notes).toBe(false)
  })
})

// SEED-056 Phase D: the flat "Document Sections" grid became "Document blocks",
// with a state hint per switch and a link to the company defaults.
describe('PresentationSettingsPanel — document blocks (SEED-056)', () => {
  it('uses the "Document blocks" legend and links to the company defaults', async () => {
    await renderPanel()
    expect(screen.getByText('Document blocks')).toBeTruthy()
    expect(screen.queryByText('Document Sections')).toBeNull()
    const link = screen.getByText('Change defaults for new estimates in Settings')
    expect(link.getAttribute('href')).toBe('/settings/estimates')
  })

  it('shows 7 switches by default; Estimate Terms and Valid Until appear only when offered', async () => {
    await renderPanel()
    expect(document.getElementById('section-estimate_terms')).toBeNull()
    expect(document.getElementById('section-valid_until')).toBeNull()
    expect(document.querySelectorAll('[id^="section-"]').length).toBe(7)
  })

  it('offers the 8th and 9th switches when the company has fine print / the estimate has a date', async () => {
    await renderPanel({ hasCompanyTerms: true, hasValidUntil: true })
    expect(document.getElementById('section-estimate_terms')).not.toBeNull()
    expect(document.getElementById('section-valid_until')).not.toBeNull()
  })

  it('each block row is its label and a switch whose state is the visibility (no hint text)', async () => {
    await renderPanel({ settings: { sections: { payment_terms: false } } })
    expect(document.getElementById('section-payment_terms')!.getAttribute('data-state')).toBe('unchecked')
    expect(document.getElementById('section-summary')!.getAttribute('data-state')).toBe('checked')
    expect(screen.queryByText('Hidden on this estimate')).toBeNull()
    expect(screen.queryByText('Shown on this estimate')).toBeNull()
  })

  it('turning on the fine print writes sections.estimate_terms', async () => {
    const onChange = vi.fn()
    await renderPanel({
      hasCompanyTerms: true,
      settings: { sections: { estimate_terms: false } },
      onChange,
    })
    fireEvent.click(document.getElementById('section-estimate_terms')!)
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    expect(payload.sections?.estimate_terms).toBe(true)
  })

  it('valid_until starts off for a legacy (NULL) estimate and can be turned on', async () => {
    const onChange = vi.fn()
    await renderPanel({ hasValidUntil: true, onChange })
    expect(document.getElementById('section-valid_until')!.getAttribute('data-state')).toBe('unchecked')
    fireEvent.click(document.getElementById('section-valid_until')!)
    const payload = onChange.mock.calls[0][0] as PresentationSettings
    expect(payload.sections?.valid_until).toBe(true)
  })
})

describe('PresentationSettingsPanel — estimate language', () => {
  it('asks before translating, then calls onLanguageChange with the picked language', async () => {
    const Panel = await loadPanel()
    const onLanguageChange = vi.fn().mockResolvedValue(undefined)
    render(
      <Panel
        open
        onOpenChange={() => {}}
        settings={null}
        onChange={() => {}}
        estimateSentOrViewed={false}
        language="en"
        onLanguageChange={onLanguageChange}
      />,
    )
    expect(screen.queryByTestId('estimate-language-confirm')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Português' }))
    expect(screen.getByTestId('estimate-language-confirm').textContent).toContain('Português')
    expect(onLanguageChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Translate' }))
    await vi.waitFor(() => expect(onLanguageChange).toHaveBeenCalledWith('pt'))
  })

  it('cancel drops the pick; no language section without a handler', async () => {
    const Panel = await loadPanel()
    const onLanguageChange = vi.fn()
    const { unmount } = render(
      <Panel open onOpenChange={() => {}} settings={null} onChange={() => {}} estimateSentOrViewed={false} language="pt" onLanguageChange={onLanguageChange} />,
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Español' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('estimate-language-confirm')).toBeNull()
    expect(onLanguageChange).not.toHaveBeenCalled()
    unmount()
    render(<Panel open onOpenChange={() => {}} settings={null} onChange={() => {}} estimateSentOrViewed={false} />)
    expect(screen.queryByText('Estimate language')).toBeNull()
  })
})

// Rule 2026-11-20: a paywalled company is read-only everywhere. The server
// refuses every write this panel makes, so the panel shows the settings with
// every control off instead of accepting changes that vanish on reload.
describe('PresentationSettingsPanel — paywalled (readOnly)', () => {
  it('disables the client slot and every control, with no second notice', async () => {
    const { onChange } = await renderPanel({
      readOnly: true,
      clientSlot: <button data-testid="link-client">Link Client</button>,
    })
    expect(screen.queryByTestId('paywall-read-only-notice')).toBeNull()
    const slot = screen.getByTestId('link-client') as HTMLButtonElement
    expect(slot.closest('fieldset[disabled]')).toBeTruthy()
    expect(slot.matches(':disabled')).toBe(true)
    for (const control of screen.getAllByRole('radio')) {
      expect((control as HTMLElement).matches(':disabled')).toBe(true)
    }
    for (const control of screen.getAllByRole('switch')) {
      expect((control as HTMLElement).matches(':disabled')).toBe(true)
    }
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps everything editable and shows no notice when not read-only', async () => {
    await renderPanel({ clientSlot: <button data-testid="link-client">Link Client</button> })
    expect(screen.queryByTestId('paywall-read-only-notice')).toBeNull()
    expect((screen.getByTestId('link-client') as HTMLButtonElement).matches(':disabled')).toBe(false)
  })
})
