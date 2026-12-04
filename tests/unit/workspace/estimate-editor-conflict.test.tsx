import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { EstimateEditor } from '@/components/workspace/estimate/estimate-editor'
import type { EstimateWithSections } from '@/lib/queries/estimate'
import type { PresentationSettings } from '@/lib/estimate/presentation-settings'
import type {
  DocumentClient,
  DocumentCompany,
  CompanyDefaults,
} from '@/components/workspace/estimate/estimate-document'

// Phase 165 Plan 02 — closes the client half of audit § B2/B6 (session-
// poisoning conflict UX) and B3 (silent write to a superseded version):
//   - a genuine RPC conflict (P0002) latches `conflictPending`, PAUSES
//     autosave (no repeated saveEstimate calls while pending), and surfaces
//     exactly ONE non-stacking notice with two non-destructive resolutions
//     ("Reload latest" / "Keep my changes").
//   - `estimate_not_current` (P0003) is terminal — folds into
//     isContentReadOnly like a lock; banner, no autosave loop.
//   - a keystroke landing DURING an in-flight save (dirty-epoch, SAVE-04)
//     keeps the editor dirty and re-saves once the in-flight save resolves.
//
// REQUIRED READING for reviewers: .planning/audits/v4.19-ESTIMATE-DEEP-AUDIT.md
// § B and .planning/phases/165-atomic-save-version-authority/165-01-SUMMARY.md.

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockRouterRefresh = vi.fn()
const mockRouterPush = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRouterRefresh, push: mockRouterPush }),
}))

const mockToastError = vi.fn()
const mockToastSuccess = vi.fn()
vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
    success: (...args: unknown[]) => mockToastSuccess(...args),
    dismiss: vi.fn(),
  },
}))

vi.mock('@/lib/i18n/use-translation', () => ({
  useTranslation: () => ({ t: (s: string) => s, language: 'en' }),
}))

const mockSetSlot = vi.fn()
vi.mock('@/components/workspace/estimate-version-context', () => ({
  useEstimateVersionSlot: () => ({ setSlot: mockSetSlot }),
}))

const mockSaveEstimate = vi.fn()
const mockSavePresentationSettings = vi.fn()
const mockCreateBlankEstimate = vi.fn()
const mockGetEstimateByIdAction = vi.fn()
const mockGetEstimateUpdatedAtAction = vi.fn()
vi.mock('@/lib/actions/estimate', () => ({
  saveEstimate: (...args: unknown[]) => mockSaveEstimate(...args),
  savePresentationSettings: (...args: unknown[]) => mockSavePresentationSettings(...args),
  createBlankEstimate: (...args: unknown[]) => mockCreateBlankEstimate(...args),
  getEstimateByIdAction: (...args: unknown[]) => mockGetEstimateByIdAction(...args),
  getEstimateUpdatedAtAction: (...args: unknown[]) => mockGetEstimateUpdatedAtAction(...args),
}))

const mockRemovePhoto = vi.fn()
vi.mock('@/lib/actions/estimate-photo', () => ({ removePhotoFromEstimate: (...args: unknown[]) => mockRemovePhoto(...args) }))

const mockRenameProject = vi.fn()
vi.mock('@/lib/actions/project', () => ({ renameProjectAction: (...args: unknown[]) => mockRenameProject(...args) }))

vi.mock('@/lib/deploy/stale-build', () => ({
  isReloadingForNewBuild: () => false,
  newerBuildIsLive: async () => false,
  recoverFromStaleBuild: async () => false,
  takeDraft: () => null,
  useHoldUpdateReload: () => {},
}))

// The document surface is 2000+ lines and irrelevant to save/conflict wiring
// -- replace with a minimal stub exposing `dispatch` via a single button so
// tests can drive reducer actions (mirrors real edits: every dispatch bumps
// editEpoch + isDirty via the reducer's own `dirty()` helper). estimate-editor
// only imports TYPES from this module besides the component itself (erased at
// compile time), so no other runtime export needs to be preserved here.
vi.mock('@/components/workspace/estimate/estimate-document', () => ({
  EstimateDocument: (props: { dispatch: (action: unknown) => void; onRenameProject?: (name: string) => Promise<void>; onDetachPhoto?: (id: string) => void }) => (
    <>
    <button
      data-testid="edit-btn"
      onClick={() =>
        props.dispatch({ type: 'UPDATE_FIELD', field: 'summary', value: `edit-${Math.random()}` })
      }
    >
      Edit
    </button>
    <button onClick={() => { void props.onRenameProject?.('Updated project').catch(() => {}) }}>Rename project</button>
    <button onClick={() => props.onDetachPhoto?.('photo-1')}>Remove photo</button>
    </>
  ),
}))

vi.mock('@/components/workspace/estimate/estimate-floating-actions', () => ({
  EstimateFloatingActions: ({ onSend, status }: { onSend: () => void; status: string }) => (
    <button type="button" onClick={onSend} disabled={status === 'saving'}>Share</button>
  ),
}))
vi.mock('@/components/workspace/estimate/presentation-settings-panel', () => ({
  PresentationSettingsPanel: ({ settings, onChange, readOnly }: {
    settings: PresentationSettings | null
    onChange: (next: PresentationSettings) => void
    readOnly: boolean
  }) => (
    <>
      <button type="button" disabled={readOnly} onClick={() => onChange({ sections: { ...settings?.sections, summary: false } })}>
        Hide summary
      </button>
      <button type="button" disabled={readOnly} onClick={() => onChange({ sections: { ...settings?.sections, timeline: false } })}>
        Hide timeline
      </button>
      <button type="button" disabled={readOnly} onClick={() => {
        onChange({ sections: { summary: false } })
        onChange({ sections: { summary: false, timeline: false } })
      }}>
        Hide summary and timeline
      </button>
    </>
  ),
}))
vi.mock('@/components/workspace/estimate/issued-invoices-panel', () => ({
  IssuedInvoicesPanel: () => null,
}))
vi.mock('@/components/workspace/estimate/generate-invoice-dialog', () => ({
  GenerateInvoiceDialog: () => null,
}))

beforeEach(() => {
  mockRouterRefresh.mockReset()
  mockRouterPush.mockReset()
  mockToastError.mockReset()
  mockToastSuccess.mockReset()
  mockSetSlot.mockReset()
  mockSaveEstimate.mockReset()
  mockSavePresentationSettings.mockReset()
  mockCreateBlankEstimate.mockReset()
  mockGetEstimateByIdAction.mockReset()
  mockGetEstimateUpdatedAtAction.mockReset()
  mockRemovePhoto.mockReset()
  mockRenameProject.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------
// Fixture + render helper
// ---------------------------------------------------------------------------

function buildEstimate(overrides: Record<string, unknown> = {}): EstimateWithSections {
  const base = {
    id: 'est-1',
    project_id: 'proj-1',
    company_id: 'company-1',
    currency_code: 'USD',
    version: 1,
    estimate_seq: 1,
    estimate_number: null,
    estimate_date: null,
    is_current: true,
    share_token: 'tok',
    public_slug_token: null,
    status: 'draft',
    language: 'en' as const,
    summary: null,
    notes: null,
    timeline: null,
    payment_terms: null,
    warranty_terms: null,
    subtotal: 0,
    discount_type: null,
    discount_value: 0,
    discount_amount: 0,
    tax_rate: 0,
    tax_amount: 0,
    total: 0,
    deposit_type: 'none' as const,
    deposit_value: null,
    balance_due: null,
    sent_at: null,
    viewed_at: null,
    responded_at: null,
    client_response: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    presentation_settings: null,
    attachedPhotos: [],
    hasSignature: false,
    sections: [],
  }
  return { ...base, ...overrides } as unknown as EstimateWithSections
}

function renderEditor(overrides?: Record<string, unknown>, onSend?: () => void, followsEstimateLink = false) {
  const estimate = buildEstimate(overrides)
  const company: DocumentCompany = {
    name: 'Acme Co',
    owner_name: null,
    phone: null,
    email: null,
    website: null,
    address: null,
    city: null,
    state: null,
    zip: null,
    logo_url: null,
    brand_primary_color: null,
  }
  const companyDefaults: CompanyDefaults = { payment_terms: null, warranty_terms: null, tax_rate: 0 }
  const client: DocumentClient | null = null

  return render(
    <EstimateEditor
      estimate={estimate}
      versions={[]}
      followsEstimateLink={followsEstimateLink}
      issuedInvoices={[]}
      paymentsEnabled={false}
      projectId="proj-1"
      companyId="company-1"
      companyBrandColor={null}
      company={company}
      companyDefaults={companyDefaults}
      estimateTemplateId="classic"
      preparedBy={null}
      recordings={[]}
      photos={[]}
      projectName="Test Project"
      projectType={null}
      client={client}
      priceBookItems={[]}
      onSend={onSend}
    />
  )
}

function successResult(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      total: 1500,
      updated_at: '2026-01-02T00:00:00.000Z',
      id_map: {},
      subtotal: 1500,
      tax_amount: 0,
      discount_amount: 0,
      balance_due: 1500,
      ...overrides,
    },
  }
}

function lastSlotCall(): { isDirty: boolean; isReadOnly: boolean } {
  const calls = mockSetSlot.mock.calls
  return calls[calls.length - 1][0]
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EstimateEditor — conflict/not-current UX (SAVE-05) + dirty-epoch (SAVE-04)', () => {
  it.each([
    ['Rename project', mockRenameProject, { data: { renamed: true } }, 'Changes saved', 'project-saved-proj-1'],
    ['Remove photo', mockRemovePhoto, { updated_at: '2026-01-02T00:00:00.000Z' }, 'Photo removed', 'estimate-saved-est-1'],
  ] as const)('waits for the confirmed independent write: %s', async (button, save, result, message, id) => {
    let finish!: (value: unknown) => void
    save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    renderEditor()
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect(mockToastSuccess).not.toHaveBeenCalled()
    await act(async () => finish(result))
    expect(mockToastSuccess).toHaveBeenCalledExactlyOnceWith(message, { id, duration: 2500, position: 'top-center' })
  })

  it.each([
    ['Rename project', mockRenameProject],
    ['Remove photo', mockRemovePhoto],
  ] as const)('does not confirm a failed independent write: %s', async (button, save) => {
    save.mockResolvedValue({ error: 'Rejected' })
    renderEditor()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: button })))
    expect(mockToastSuccess).not.toHaveBeenCalled()
  })

  it('announces each confirmed autosave once, without stacking successes or notifying on mount', async () => {
    vi.useFakeTimers()
    let finish!: (value: unknown) => void
    mockSaveEstimate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    mockSaveEstimate.mockResolvedValueOnce(successResult())
    renderEditor()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(mockToastSuccess).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(mockToastSuccess).not.toHaveBeenCalled()
    await act(async () => finish(successResult()))
    expect(mockToastSuccess).toHaveBeenCalledExactlyOnceWith('Changes saved', { id: 'estimate-saved-est-1', duration: 2500, position: 'top-center' })
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(mockToastSuccess).toHaveBeenCalledTimes(2)
    expect(mockToastSuccess.mock.calls[1]).toEqual(mockToastSuccess.mock.calls[0])
  })

  it('shows only one confirmation for a keyboard save', async () => {
    mockSaveEstimate.mockResolvedValue(successResult())
    renderEditor()
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => fireEvent.keyDown(window, { key: 's', ctrlKey: true }))
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(mockToastSuccess).toHaveBeenCalledExactlyOnceWith('Changes saved', { id: 'estimate-saved-est-1', duration: 2500, position: 'top-center' })
  })

  it.each([
    { error: 'Invalid estimate' },
    { error: 'Changed elsewhere', conflict: true },
    { error: 'estimate_locked' },
    { error: 'estimate_not_current' },
    {},
  ])('does not announce success for a rejected or unconfirmed save: %j', async result => {
    mockSaveEstimate.mockResolvedValue(result)
    renderEditor()
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
    expect(mockToastSuccess).not.toHaveBeenCalled()
  })

  it('a conflict pauses autosave (no repeated saveEstimate calls while conflictPending) and shows ONE non-stacking notice with both resolutions', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValue({
      error: 'This estimate was changed elsewhere since you last loaded it.',
      conflict: true as const,
    })

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })

    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(mockToastError).toHaveBeenCalledTimes(1)
    const [, options] = mockToastError.mock.calls[0] as [string, Record<string, unknown>]
    expect(options.id).toBe('estimate-save-conflict')
    expect(typeof (options.action as { onClick: unknown }).onClick).toBe('function')
    expect(typeof (options.cancel as { onClick: unknown }).onClick).toBe('function')

    // A further edit while conflictPending must NOT re-fire autosave.
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    // Still exactly one notice — no stacking.
    expect(mockToastError).toHaveBeenCalledTimes(1)
  })

  it('"Keep my changes" reads the server version and saves with compare-and-set against THAT value (never blind)', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValueOnce({
      error: 'This estimate was changed elsewhere since you last loaded it.',
      conflict: true as const,
    })
    mockSaveEstimate.mockResolvedValueOnce(successResult())
    mockGetEstimateUpdatedAtAction.mockResolvedValue({ data: { updated_at: '2026-03-05T00:00:00.000Z' } })

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    // The first save carried the editor's own baseline.
    expect((mockSaveEstimate.mock.calls[0][0] as { expectedUpdatedAt?: string }).expectedUpdatedAt).toBe(
      '2026-01-01T00:00:00.000Z'
    )

    const [, options] = mockToastError.mock.calls[0] as [string, { action: { onClick: () => void } }]
    await act(async () => {
      options.action.onClick()
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockGetEstimateUpdatedAtAction).toHaveBeenCalledWith('est-1')
    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)
    // Compare-and-set against the version just read, never undefined and never the stale baseline.
    const secondCallPayload = mockSaveEstimate.mock.calls[1][0] as { expectedUpdatedAt?: string }
    expect(secondCallPayload.expectedUpdatedAt).toBe('2026-03-05T00:00:00.000Z')

    // conflictPending cleared -> a subsequent edit resumes normal autosave, now on the saved version.
    fireEvent.click(screen.getByTestId('edit-btn'))
    mockSaveEstimate.mockResolvedValueOnce(successResult())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(3)
    expect((mockSaveEstimate.mock.calls[2][0] as { expectedUpdatedAt?: string }).expectedUpdatedAt).toBe(
      '2026-01-02T00:00:00.000Z'
    )
  })

  it('"Keep my changes" shows the conflict notice again when the version changed once more in between', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValue({
      error: 'This estimate was changed elsewhere since you last loaded it.',
      conflict: true as const,
    })
    mockGetEstimateUpdatedAtAction.mockResolvedValue({ data: { updated_at: '2026-03-05T00:00:00.000Z' } })

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    const [, options] = mockToastError.mock.calls[0] as [string, { action: { onClick: () => void } }]
    await act(async () => {
      options.action.onClick()
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)
    expect(mockToastError).toHaveBeenCalledTimes(2)
    expect((mockToastError.mock.calls[1][1] as { id: string }).id).toBe('estimate-save-conflict')
  })

  it('"Keep my changes" never saves when the server version cannot be read', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValue({
      error: 'This estimate was changed elsewhere since you last loaded it.',
      conflict: true as const,
    })
    mockGetEstimateUpdatedAtAction.mockResolvedValue({ error: 'Estimate not found' })

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    const [, options] = mockToastError.mock.calls[0] as [string, { action: { onClick: () => void } }]
    await act(async () => {
      options.action.onClick()
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(mockToastError).toHaveBeenCalledTimes(2)
    expect((mockToastError.mock.calls[1][1] as { id: string }).id).toBe('estimate-save-conflict')
  })

  it('a failing autosave backs off (6 s, 12 s, ...) and shows the error toast once per streak', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValue({ error: 'Failed to save estimate' })

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)

    // Not retried before the 6 s backoff...
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5900)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)

    // ...then 12 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11900)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(3)

    // One toast for the whole streak.
    expect(mockToastError).toHaveBeenCalledTimes(1)
    expect((mockToastError.mock.calls[0][1] as { id: string }).id).toBe('estimate-save-error')
  })

  it('a failed save is retried immediately when the browser comes back online, and a success ends the streak', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValueOnce({ error: 'Failed to save estimate' })
    mockSaveEstimate.mockResolvedValueOnce(successResult())

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)

    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)

    // The streak is over: the next failure toasts again.
    mockSaveEstimate.mockResolvedValue({ error: 'Failed to save estimate' })
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockToastError).toHaveBeenCalledTimes(2)
  })

  it('"Reload latest" discards local edits via handleDiscard and clears conflictPending', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValue({
      error: 'This estimate was changed elsewhere since you last loaded it.',
      conflict: true as const,
    })
    mockGetEstimateByIdAction.mockResolvedValue({ data: buildEstimate({ updated_at: '2026-02-01T00:00:00.000Z' }) })

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)

    const [, options] = mockToastError.mock.calls[0] as [string, { cancel: { onClick: () => void } }]
    await act(async () => {
      options.cancel.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockGetEstimateByIdAction).toHaveBeenCalledTimes(1)
    expect(mockToastSuccess).toHaveBeenCalledWith('Changes discarded')
  })

  it('estimate_not_current is terminal: shows a banner, folds into isContentReadOnly, and stops the autosave loop', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValue({ error: 'estimate_not_current' })

    renderEditor()

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })

    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(screen.getByText('This version was superseded')).toBeTruthy()
    expect(lastSlotCall().isReadOnly).toBe(true)

    // Further edits must not trigger more autosave calls (terminal, like a lock).
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
  })

  it('navigates to the new version when recovering from a superseded linked estimate', async () => {
    vi.useFakeTimers()
    mockSaveEstimate.mockResolvedValue({ error: 'estimate_not_current' })
    mockCreateBlankEstimate.mockResolvedValue({ data: { estimateId: 'new-estimate' } })
    renderEditor(undefined, undefined, true)

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create new version' }))
    })

    expect(mockRouterPush).toHaveBeenCalledWith('/projects/proj-1?tab=estimate&estimate=new-estimate', { scroll: false })
    expect(mockRouterRefresh).not.toHaveBeenCalled()
    expect(mockGetEstimateByIdAction).not.toHaveBeenCalled()
  })

  it('an edit landing mid-save keeps the editor dirty (epoch mismatch) and re-saves once the in-flight save resolves', async () => {
    vi.useFakeTimers()
    let resolveFirst: ((value: unknown) => void) | null = null
    mockSaveEstimate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )
    mockSaveEstimate.mockImplementationOnce(() => Promise.resolve(successResult()))

    renderEditor()

    // Edit #1 -> editEpoch 0 -> 1. Autosave schedules the first save.
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    // The first save is still in flight (its promise is unresolved) -- isDirty
    // must still read true (it hasn't been cleared yet).
    expect(lastSlotCall().isDirty).toBe(true)

    // Edit #2 lands WHILE the first save is in flight -> editEpoch 1 -> 2.
    fireEvent.click(screen.getByTestId('edit-btn'))
    expect(lastSlotCall().isDirty).toBe(true)

    // Resolve the first (stale-epoch) save -> MARK_SAVED's savedEpoch (1) !==
    // the CURRENT editEpoch (2) -> isDirty must stay true (audit B4 guard).
    await act(async () => {
      resolveFirst?.(successResult())
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(lastSlotCall().isDirty).toBe(true)

    // Because isDirty is still true, the autosave effect (re-triggered by
    expect(mockToastSuccess).not.toHaveBeenCalled()
    // edit #2's state change) scheduled a SECOND save -- advance to fire it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)
    // This second save's savedEpoch (2) now matches the current editEpoch (2,
    // no further edits landed) -> isDirty finally clears.
    expect(lastSlotCall().isDirty).toBe(false)
    expect(mockToastSuccess).toHaveBeenCalledExactlyOnceWith('Changes saved', { id: 'estimate-saved-est-1', duration: 2500, position: 'top-center' })

    // No more edits -> no further autosave firing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)
  })
})

describe('EstimateEditor — Share preflight', () => {
  it.each([
    ['conflict', { error: 'Changed elsewhere', conflict: true }],
    ['validation error', { error: 'Invalid price' }],
    ['server-discovered lock', { error: 'estimate_locked' }],
  ])('keeps Share closed after a %s', async (_label, result) => {
    mockSaveEstimate.mockResolvedValue(result)
    const onSend = vi.fn()
    renderEditor({}, onSend)

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(onSend).not.toHaveBeenCalled()
    expect(lastSlotCall().isDirty).toBe(true)

    // The conflict and read-only paths must still protect the unsaved draft
    // after a second click, once the server rejection has been reflected in the UI.
    if ('conflict' in result || result.error === 'estimate_locked') {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
      expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
      expect(onSend).not.toHaveBeenCalled()
    }
  })

  it('keeps the local draft and Share closed when the save request rejects', async () => {
    mockSaveEstimate.mockRejectedValue(new Error('Offline'))
    const onSend = vi.fn()
    renderEditor({}, onSend)

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))

    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(onSend).not.toHaveBeenCalled()
    expect(lastSlotCall().isDirty).toBe(true)
    expect(mockToastError).toHaveBeenCalledWith('Could not save your changes. Try again.', expect.anything())
  })

  it('shares the editable draft after the clicked save succeeds', async () => {
    mockSaveEstimate.mockResolvedValue(successResult())
    const onSend = vi.fn()
    renderEditor({}, onSend)

    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))

    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(lastSlotCall().isDirty).toBe(false)
    expect(onSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ review: expect.anything() }))
  })

  it('leaves Share closed for an edit made during the save and lets the owner retry after autosave', async () => {
    vi.useFakeTimers()
    let finishSave: (result: ReturnType<typeof successResult>) => void = () => {}
    mockSaveEstimate.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve }))
    mockSaveEstimate.mockResolvedValue(successResult({ updated_at: '2026-01-03T00:00:00.000Z' }))
    const onSend = vi.fn()
    renderEditor({}, onSend)

    fireEvent.click(screen.getByTestId('edit-btn'))
    fireEvent.click(screen.getByRole('button', { name: 'Share' }))
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    expect(mockSaveEstimate).toHaveBeenCalledTimes(1)
    expect(onSend).not.toHaveBeenCalled()

    await act(async () => finishSave(successResult()))
    expect(lastSlotCall().isDirty).toBe(true)
    expect(onSend).not.toHaveBeenCalled()
    expect(mockToastError).toHaveBeenCalledWith('Save your latest changes before sharing.')

    await act(async () => vi.advanceTimersByTimeAsync(3000))
    expect(lastSlotCall().isDirty).toBe(false)
    expect(onSend).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
    expect(mockSaveEstimate).toHaveBeenCalledTimes(2)
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it.each([
    { client_response: 'accepted' },
    { hasSignature: true },
  ])('shares a clean read-only estimate without saving (%o)', async (overrides) => {
    const onSend = vi.fn()
    renderEditor(overrides, onSend)

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))

    expect(onSend).toHaveBeenCalledExactlyOnceWith()
    expect(mockSaveEstimate).not.toHaveBeenCalled()
  })

  it.each([
    ['fails', { error: 'Presentation could not be saved' }, false],
    ['succeeds', { data: { updated_at: '2026-01-03T00:00:00.000Z' } }, true],
  ] as const)('waits for the latest presentation change on an accepted estimate when it %s', async (_label, secondResult, shares) => {
    const afterFirst = '2026-01-02T00:00:00.000Z'
    let finishFirst!: () => void
    let finishSecond!: () => void
    mockSavePresentationSettings.mockImplementationOnce(() => new Promise((resolve) => {
      finishFirst = () => resolve({ data: { updated_at: afterFirst } })
    }))
    mockSavePresentationSettings.mockImplementationOnce(() => new Promise((resolve) => {
      finishSecond = () => resolve(secondResult)
    }))
    const onSend = vi.fn()
    renderEditor({ client_response: 'accepted' }, onSend)

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Hide summary' })))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Hide timeline' })))
    expect(mockSavePresentationSettings).toHaveBeenCalledTimes(1)
    await act(async () => finishFirst())
    expect(mockToastSuccess).not.toHaveBeenCalled()
    expect(mockSavePresentationSettings).toHaveBeenNthCalledWith(2, 'est-1', {
      sections: { summary: false, timeline: false },
    }, afterFirst)
    expect(lastSlotCall().isDirty).toBe(true)

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
    expect(onSend).not.toHaveBeenCalled()
    await act(async () => finishSecond())

    expect(lastSlotCall().isDirty).toBe(!shares)
    expect(onSend).toHaveBeenCalledTimes(shares ? 1 : 0)
    if (shares) expect(mockToastSuccess).toHaveBeenCalledExactlyOnceWith('Display settings saved', { id: 'estimate-saved-est-1', duration: 2500, position: 'top-center' })
    else expect(mockToastSuccess).not.toHaveBeenCalled()
    if (!shares) {
      expect(mockToastError).toHaveBeenCalledWith('Save your latest changes before sharing.')
    }
    expect(mockSaveEstimate).not.toHaveBeenCalled()
  })

  it('uses the committed edit epoch for presentation settings batched into one render', async () => {
    mockSavePresentationSettings.mockResolvedValue({ data: { updated_at: '2026-01-02T00:00:00.000Z' } })
    const onSend = vi.fn()
    renderEditor({ client_response: 'accepted' }, onSend)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Hide summary and timeline' })))

    expect(mockSavePresentationSettings).toHaveBeenCalledExactlyOnceWith('est-1', {
      sections: { summary: false, timeline: false },
    }, '2026-01-01T00:00:00.000Z')
    expect(lastSlotCall().isDirty).toBe(false)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
    expect(onSend).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps a rejected content edit dirty after an independent presentation save', async () => {
    mockSaveEstimate.mockResolvedValue({ error: 'estimate_locked' })
    mockSavePresentationSettings.mockResolvedValue({ data: { updated_at: '2026-01-02T00:00:00.000Z' } })
    const onSend = vi.fn()
    renderEditor({}, onSend)
    fireEvent.click(screen.getByTestId('edit-btn'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
    expect(lastSlotCall()).toMatchObject({ isDirty: true, isReadOnly: true })

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Hide summary' })))
    expect(mockSavePresentationSettings).toHaveBeenCalledTimes(1)
    expect(lastSlotCall().isDirty).toBe(true)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })))
    expect(onSend).not.toHaveBeenCalled()
  })
})
