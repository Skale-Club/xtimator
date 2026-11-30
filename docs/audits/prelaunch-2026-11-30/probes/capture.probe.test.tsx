import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EstimateOutcome } from '@/lib/estimate/poll-outcome'
import type { Photo } from '@/lib/queries/photo'

// MediaRecorder is checked at module import time. Model the final asynchronous
// data/stop sequence so the real component's handlers run as in a browser.
const browser = vi.hoisted(() => {
  const track = { addEventListener: vi.fn(), removeEventListener: vi.fn(), stop: vi.fn() }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }

  class TestRecorder {
    static isTypeSupported = () => true
    state: 'inactive' | 'recording' | 'paused' = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null

    start() { this.state = 'recording' }
    pause() { this.state = 'paused' }
    resume() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['synthetic audio']) })
        this.onstop?.()
      })
    }
  }

  class TestAudioContext {
    state = 'running'
    close = vi.fn(async () => {})
    createMediaStreamSource = () => ({ connect: vi.fn() })
    createAnalyser = () => ({ fftSize: 0 })
  }

  vi.stubGlobal('MediaRecorder', TestRecorder)
  vi.stubGlobal('AudioContext', TestAudioContext)
  return { stream }
})

const boundary = vi.hoisted(() => ({
  audioUpload: vi.fn(async () => ({ path: 'synthetic/audio.webm' })),
  startRecordingPipeline: vi.fn<(input: Record<string, unknown>) => Promise<{
    data: { recordingId: string; transcribeJobId: string }
  }>>(),
  createTextRecording: vi.fn(),
  requestRefine: vi.fn(),
  uploadProjectPhoto: vi.fn<() => Promise<{ data: Photo }>>(),
  deletePhoto: vi.fn(),
  pollEstimateOutcome: vi.fn<(options: { attemptId: string }) => Promise<EstimateOutcome>>(),
  fetch: vi.fn(async () => new Response('{}', { status: 202 })),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/lib/i18n/use-translation', () => {
  const translation = () => ({ t: (s: string) => s, language: 'en' })
  return { useTranslation: translation, useAppTranslation: translation }
})
vi.mock('@/lib/i18n/language-context', () => ({ useLanguage: () => ({ language: 'en' }), useAppLanguage: () => 'en' }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), {
  error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(),
}) }))

vi.mock('@/lib/actions/recording', () => ({
  startRecordingPipeline: boundary.startRecordingPipeline,
  createTextRecording: boundary.createTextRecording,
  reportClientPipelineFailure: vi.fn(async () => undefined),
}))
vi.mock('@/lib/actions/estimate', () => ({ createBlankEstimate: vi.fn(), getEstimateByIdAction: vi.fn() }))
vi.mock('@/lib/actions/photo', () => ({ uploadProjectPhoto: boundary.uploadProjectPhoto, deletePhoto: boundary.deletePhoto }))
vi.mock('@/lib/actions/attempt-outcome', () => ({ getStepMedians: vi.fn(async () => ({})) }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('@/lib/storage', () => ({ createStorage: () => ({}) }))
vi.mock('@/lib/storage/browser-upload', () => ({ uploadViaTicket: boundary.audioUpload }))
vi.mock('@/lib/capture/blob-store', () => ({
  savePendingCapture: vi.fn(async () => undefined), getPendingCapture: vi.fn(async () => null),
  deletePendingCapture: vi.fn(async () => undefined), appendInflightChunk: vi.fn(async () => true),
  getInflightCapture: vi.fn(async () => null), deleteInflightCapture: vi.fn(async () => undefined),
  isAvailable: () => false,
}))
vi.mock('@/lib/capture/refine-client', () => ({ requestRefine: boundary.requestRefine, REFINE_MAX_PHOTOS: 5 }))
vi.mock('@/lib/utils/image-compressor', () => ({
  isLikelyHeic: vi.fn(async () => false), compressImage: vi.fn(async () => new Blob(['synthetic photo'])),
}))
vi.mock('@/lib/estimate/poll-outcome', () => ({
  pollEstimateOutcome: boundary.pollEstimateOutcome,
  getCurrentEstimateId: vi.fn(async () => null),
}))
vi.mock('@/hooks/use-wake-lock', () => ({ useWakeLock: () => {} }))
vi.mock('@/lib/notifications/push-client', () => ({
  canOfferPushNow: () => false, enableBrowserPush: vi.fn(),
  needsHomeScreenInstall: () => false, isPushSupported: () => false,
}))
vi.mock('@/components/workspace/audio/waveform-visualizer', () => ({ WaveformVisualizer: () => null }))
vi.mock('@/components/estimate/estimate-language-selector', () => ({ EstimateLanguageSelector: () => null }))
vi.mock('@/lib/estimate/background-generations', () => ({ addBackgroundGeneration: vi.fn(), removeBackgroundGeneration: vi.fn() }))
vi.mock('@/components/billing/buy-credits', () => ({ BuyCreditsInline: () => null }))

import { CaptureRecorder } from '@/components/capture/capture-recorder'

function renderRecorder(refineEstimateId?: string) {
  const project = { id: 'project-1', company_id: 'company-1', name: 'Synthetic project' } as never
  return render(<CaptureRecorder project={project} companyId="company-1" projectId="project-1"
    variant="popup" refineEstimateId={refineEstimateId} />)
}

async function startVoice() {
  fireEvent.click(screen.getByTestId('capture-mic'))
  await screen.findByTestId('capture-recording-status')
}

async function stopVoice() {
  // Keep the test fast while making the take unambiguously long enough.
  const before = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(before + 5000)
  try {
    await act(async () => { fireEvent.click(screen.getByTestId('capture-mic')) })
  } finally {
    clock.mockRestore()
  }
}

const firstFailure: EstimateOutcome = { state: 'failed', step: 'transcribe', reason: 'Synthetic failure' }

beforeEach(() => {
  vi.clearAllMocks()
  boundary.startRecordingPipeline.mockResolvedValue({ data: { recordingId: 'recording-1', transcribeJobId: 'job-1' } })
  boundary.pollEstimateOutcome.mockImplementation(async ({ attemptId }) => {
    expect(attemptId).toBeTruthy()
    return { state: 'completed', estimateId: 'estimate-1' }
  })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true, value: { getUserMedia: vi.fn(async () => browser.stream) },
  })
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: () => 'blob:local-fixture' },
    revokeObjectURL: { configurable: true, value: vi.fn() },
  })
  vi.stubGlobal('fetch', boundary.fetch)
})

afterEach(() => { cleanup() })

describe('Capture audit probes (a pass confirms the reported defect)', () => {
  it('reproduces the voice-refinement stall after a valid take', async () => {
    renderRecorder('estimate-1')
    await startVoice()
    expect(screen.getByTestId('capture-mic')).toHaveTextContent('Finish recording')
    await stopVoice()

    expect(screen.getByTestId('capture-processing-overlay')).toBeInTheDocument()
    expect(screen.getByTestId('checklist-row-save_recording')).toHaveAttribute('data-state', 'active')
    expect(screen.queryByTestId('capture-description')).toBeNull()
    expect(screen.queryByTestId('refine-voice-chip')).toBeNull()
    expect(screen.queryByTestId('refine-preview-btn')).toBeNull()
    expect(screen.queryByTestId('capture-continue-in-background')).toBeNull()
    expect(boundary.audioUpload).not.toHaveBeenCalled()
    expect(boundary.startRecordingPipeline).not.toHaveBeenCalled()
    expect(boundary.requestRefine).not.toHaveBeenCalled()
  })

  it('reproduces typed scope missing from a successful audio dispatch despite the inclusion message', async () => {
    const scope = 'Exclude the detached garage and replace exactly twelve posts.'
    renderRecorder()
    fireEvent.change(screen.getByTestId('capture-description'), { target: { value: scope } })
    await startVoice()
    expect(screen.getByText('Goes with the recording: the typed text')).toBeInTheDocument()
    await stopVoice()

    await waitFor(() => expect(boundary.startRecordingPipeline).toHaveBeenCalledTimes(1))
    expect(boundary.audioUpload).toHaveBeenCalledTimes(1)
    expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(1)
    expect(boundary.createTextRecording).not.toHaveBeenCalled()
    expect(JSON.stringify(boundary.startRecordingPipeline.mock.calls[0])).not.toContain(scope)
    expect(boundary.fetch).not.toHaveBeenCalled()
  })

  it('reproduces a removed uploading photo remaining eligible for photo-only generation', async () => {
    let finishUpload: (result: { data: Photo }) => void = () => {}
    boundary.uploadProjectPhoto.mockReturnValueOnce(new Promise((resolve) => { finishUpload = resolve }))
    const { container } = renderRecorder()
    const input = container.querySelector('input[type=file]')
    expect(input).not.toBeNull()
    fireEvent.change(input!, { target: { files: [new File(['image'], 'test.png', { type: 'image/png' })] } })

    fireEvent.click(await screen.findByTestId('capture-remove-photo'))
    expect(boundary.uploadProjectPhoto).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('capture-remove-photo')).toBeNull()
    expect(screen.queryByTestId('generate-estimate-btn')).toBeNull()

    await act(async () => { finishUpload({ data: { id: 'photo-1' } as Photo }) })
    expect(screen.queryByTestId('capture-remove-photo')).toBeNull()
    expect(boundary.deletePhoto).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('generate-estimate-btn'))
    await waitFor(() => expect(boundary.fetch).toHaveBeenCalledWith('/api/analyze-photos', expect.objectContaining({ method: 'POST' })))
  })

  it('observes the real Retry button dispatching a new request under the old journal attempt ID', async () => {
    boundary.pollEstimateOutcome.mockResolvedValueOnce(firstFailure)
    renderRecorder()
    await startVoice()
    await stopVoice()

    fireEvent.click(await screen.findByRole('button', { name: /retry/i }))
    await waitFor(() => expect(boundary.startRecordingPipeline).toHaveBeenCalledTimes(2))
    const [first, second] = boundary.startRecordingPipeline.mock.calls.map(([input]) => input)
    expect(first.attemptId).toBeTruthy()
    expect(second.attemptId).toBe(first.attemptId)
    expect(second.requestId).not.toBe(first.requestId)
    expect(second.recordingId).toBe('recording-1')
  })
})
