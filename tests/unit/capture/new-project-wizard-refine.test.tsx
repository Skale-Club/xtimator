import { describe, it, expect, vi, beforeEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const { push } = vi.hoisted(() => ({ push: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a) } }))
vi.mock('@/lib/i18n/use-translation', () => ({
  useTranslation: () => ({ t: (s: string) => s, language: 'en' }),
  useAppTranslation: () => ({ t: (s: string) => s, language: 'en' }),
}))
vi.mock('@/lib/actions/project', () => ({
  resumeOrCreateDraftProjectAction: vi.fn(),
  getProjectMinimalAction: vi.fn(async () => ({ data: { id: 'proj-1', company_id: 'co-1', name: 'P' } })),
}))
vi.mock('@/lib/actions/estimate', () => ({ createBlankEstimate: vi.fn() }))
vi.mock('@/lib/capture/blob-store', () => ({ getPendingCapture: vi.fn(async () => null) }))
vi.mock('@/lib/billing/block-toast', () => ({
  showBillingBlockToast: vi.fn(),
  billingBlockCopy: (code: string) =>
    code === 'out_of_credits'
      ? { title: "You're out of credits", description: 'Buy credits to keep creating estimates.', cta: 'Buy credits' }
      : { title: 'Your free credits are used up', description: 'Subscribe to Xtimator Pro to keep creating estimates.', cta: 'Subscribe' },
}))
const getCurrentEstimateId = vi.fn()
vi.mock('@/lib/estimate/poll-outcome', () => ({
  getCurrentEstimateIdOrThrow: (...a: unknown[]) => getCurrentEstimateId(...a),
}))
vi.mock('next/dynamic', () => ({
  default: () =>
    function Stub(props: { refineEstimateId?: string; initialText?: string; projectId?: string }) {
      return (
        <div
          data-testid="recorder-stub"
          data-refine={props.refineEstimateId ?? ''}
          data-initial={props.initialText ?? ''}
          data-project={props.projectId ?? ''}
        />
      )
    },
}))

import { NewProjectWizard } from '@/components/projects/new-project-wizard'
import { editEstimateHref } from '@/components/projects/new-project-dialog'
import { consumeSearchParam } from '@/lib/utils/modal-url'
import { getPendingCapture } from '@/lib/capture/blob-store'
import { getProjectMinimalAction, resumeOrCreateDraftProjectAction } from '@/lib/actions/project'
import { createBlankEstimate } from '@/lib/actions/estimate'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getPendingCapture).mockResolvedValue(null)
  localStorage.clear()
  window.history.replaceState(null, '', '/projects/proj-1')
})

describe('editEstimateHref + consumeSearchParam', () => {
  it('round-trips the Answer with AI text and removes the param once read', () => {
    const href = editEstimateHref('tab=estimate', 'proj-1', 'Q: Size?\nA: ')
    window.history.replaceState(null, '', `/projects/proj-1${href}`)
    expect(consumeSearchParam('refinePrefill')).toBe('Q: Size?\nA: ')
    expect(window.location.search).not.toContain('refinePrefill')
    expect(window.location.search).toContain('editProjectId=proj-1')
    expect(consumeSearchParam('refinePrefill')).toBeNull()
  })
})

describe('NewProjectWizard edit mode', () => {
  it('opens in refine mode when the project has a current estimate, seeding the prefill once', async () => {
    getCurrentEstimateId.mockResolvedValue('est-1')
    window.history.replaceState(null, '', `/projects/proj-1${editEstimateHref('', 'proj-1', 'Q: a\nA: ')}`)
    render(<NewProjectWizard editProjectId="proj-1" />)
    const stub = await screen.findByTestId('recorder-stub')
    expect(stub).toHaveAttribute('data-refine', 'est-1')
    expect(stub).toHaveAttribute('data-initial', 'Q: a\nA: ')
    expect(window.location.search).not.toContain('refinePrefill')
  })

  it('keeps generate mode (no refine id) when the project has no current estimate', async () => {
    getCurrentEstimateId.mockResolvedValue(null)
    render(<NewProjectWizard editProjectId="proj-1" />)
    const stub = await screen.findByTestId('recorder-stub')
    expect(stub).toHaveAttribute('data-refine', '')
  })

  it('never falls back to generate when the current-estimate read fails', async () => {
    // A failed read is not "no estimate": the popup must stop with an error,
    // never mount the recorder in generate mode (it would regenerate from scratch).
    getCurrentEstimateId.mockRejectedValue(new Error('network down'))
    render(<NewProjectWizard editProjectId="proj-1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the current estimate. Please try again.')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByTestId('recorder-stub')).toBeNull()
  })
})

describe('NewProjectWizard load recovery', () => {
  it('lets a user with an invalid legacy prelink continue without that client', async () => {
    window.history.replaceState(null, '', '/projects?modal=new-project&clientId=missing-client')
    vi.mocked(resumeOrCreateDraftProjectAction)
      .mockResolvedValueOnce({ error: 'Client not found' })
      .mockResolvedValueOnce({ data: { id: 'proj-2', company_id: 'co-1' } as never })
    const close = vi.fn()

    render(<NewProjectWizard onComplete={close} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('The linked client is unavailable.')
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(resumeOrCreateDraftProjectAction).toHaveBeenNthCalledWith(1, null, 'missing-client')
    expect(screen.queryByTestId('recorder-stub')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Continue without a client' }))

    expect(await screen.findByTestId('recorder-stub')).toHaveAttribute('data-project', 'proj-2')
    expect(resumeOrCreateDraftProjectAction).toHaveBeenNthCalledWith(2, null, undefined)
    expect(new URLSearchParams(window.location.search).has('clientId')).toBe(false)
    expect(close).not.toHaveBeenCalled()
  })

  it('keeps failure details private and lets the user retry or close', async () => {
    vi.mocked(resumeOrCreateDraftProjectAction)
      .mockRejectedValueOnce(new Error('Internal provider details'))
      .mockResolvedValueOnce({ error: 'Internal provider details' } as never)
    const close = vi.fn()

    render(<NewProjectWizard onComplete={close} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the project. Please try again.')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the project. Please try again.')
    expect(resumeOrCreateDraftProjectAction).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Internal provider details')).toBeNull()
    expect(toastError).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(close).toHaveBeenCalledOnce()
  })
})

// Credits plan 2026-11-20: out of credits shows the packs inside the block.
vi.mock('@/components/billing/buy-credits', () => ({
  BuyCreditsInline: () => <div data-testid="buy-credits-inline" />,
}))

describe('NewProjectWizard new mode when the company cannot start an estimate', () => {
  it('opens a blank estimate when AI credits have run out', async () => {
    vi.mocked(resumeOrCreateDraftProjectAction)
      .mockResolvedValueOnce({ error: 'blocked', code: 'paywalled' })
      .mockResolvedValueOnce({ data: { id: 'manual-project' } as never })
    vi.mocked(createBlankEstimate).mockResolvedValueOnce({ data: { estimateId: 'manual-estimate' } })

    render(<NewProjectWizard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Start blank' }))

    await waitFor(() => expect(push).toHaveBeenCalledWith('/projects/manual-project?tab=estimate&estimate=manual-estimate'))
    expect(resumeOrCreateDraftProjectAction).toHaveBeenLastCalledWith(null, undefined, 'manual')
    expect(createBlankEstimate).toHaveBeenCalledExactlyOnceWith('manual-project')
  })

  it('omits manual creation when the plan setting disables it', async () => {
    vi.mocked(resumeOrCreateDraftProjectAction).mockResolvedValueOnce({ error: 'blocked', code: 'paywalled' })
    render(<NewProjectWizard manualEstimates={false} />)
    await screen.findByTestId('new-xtimate-blocked')
    expect(screen.queryByRole('button', { name: 'Start blank' })).toBeNull()
  })

  it('recovers the bound original project before applying new-project credit gates', async () => {
    localStorage.setItem('xtimator:draft-project-id', 'proj-1')
    vi.mocked(getPendingCapture).mockResolvedValueOnce({
      key: 'new:proj-1', buffer: new ArrayBuffer(16), mimeType: 'audio/webm', durationSeconds: 12, createdAt: Date.now(),
      dispatch: { companyId: 'co-1', projectId: 'proj-1', estimateLanguage: 'en', typedScope: '', attemptId: 'a', requestId: 'r' },
    })
    vi.mocked(getProjectMinimalAction).mockResolvedValueOnce({ data: {
      id: 'proj-1', company_id: 'co-1', name: 'Original', status: 'estimate_ready',
    } as never })

    render(<NewProjectWizard />)

    expect(await screen.findByTestId('recorder-stub')).toHaveAttribute('data-project', 'proj-1')
    expect(getProjectMinimalAction).toHaveBeenCalledWith('proj-1', 'co-1')
    expect(resumeOrCreateDraftProjectAction).not.toHaveBeenCalled()
  })

  it('paywalled: shows the block with Subscribe instead of an endless loader', async () => {
    const { resumeOrCreateDraftProjectAction } = await import('@/lib/actions/project')
    vi.mocked(resumeOrCreateDraftProjectAction).mockResolvedValue({ error: 'blocked', code: 'paywalled' } as never)
    render(<NewProjectWizard />)
    const blocked = await screen.findByTestId('new-xtimate-blocked')
    expect(blocked).toHaveAttribute('data-state', 'paywalled')
    expect(screen.getByText('Your free credits are used up')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Subscribe' })).toBeInTheDocument()
    expect(screen.queryByTestId('buy-credits-inline')).toBeNull()
    expect(screen.queryByTestId('recorder-stub')).toBeNull()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('out_of_credits: shows the block with the packs right there', async () => {
    const { resumeOrCreateDraftProjectAction } = await import('@/lib/actions/project')
    vi.mocked(resumeOrCreateDraftProjectAction).mockResolvedValue({ error: 'blocked', code: 'out_of_credits' } as never)
    render(<NewProjectWizard />)
    const blocked = await screen.findByTestId('new-xtimate-blocked')
    expect(blocked).toHaveAttribute('data-state', 'out_of_credits')
    expect(screen.getByText("You're out of credits")).toBeInTheDocument()
    expect(screen.getByTestId('buy-credits-inline')).toBeInTheDocument()
    expect(screen.queryByTestId('recorder-stub')).toBeNull()
    expect(toastError).not.toHaveBeenCalled()
  })
})
