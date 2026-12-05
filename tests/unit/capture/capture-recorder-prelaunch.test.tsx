import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EstimateOutcome } from '@/lib/estimate/poll-outcome'
import type { Photo } from '@/lib/queries/photo'
import type { RefineResult } from '@/lib/capture/refine-client'
import type { AttemptOutcome } from '@/lib/actions/attempt-outcome'
import type { PendingCapture } from '@/lib/capture/blob-store'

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
  requestRefine: vi.fn<() => Promise<RefineResult>>(),
  getEstimateByIdAction: vi.fn(async () => ({ data: { sections: [], summary: 'Original summary' } })),
  uploadProjectPhoto: vi.fn<() => Promise<{ data: Photo }>>(),
  deletePhoto: vi.fn<() => Promise<{ data: boolean } | { error: string }>>(),
  removeCapturePhoto: vi.fn<() => Promise<{ data: boolean } | { error: string }>>(),
  compressImage: vi.fn(async () => new Blob(['synthetic photo'])),
  pollEstimateOutcome: vi.fn<(options: { attemptId: string; requestId: string }) => Promise<EstimateOutcome>>(),
  getAttemptOutcome: vi.fn<(attemptId: string, requestId: string, projectId: string) => Promise<AttemptOutcome>>(),
  getPendingCapture: vi.fn<(key: string) => Promise<PendingCapture | null>>(),
  fetch: vi.fn(async (_url: string, _options: RequestInit) => new Response('{}', { status: 202 })),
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
vi.mock('@/lib/actions/estimate', () => ({ createBlankEstimate: vi.fn(), getEstimateByIdAction: boundary.getEstimateByIdAction }))
vi.mock('@/lib/actions/photo', () => ({
  uploadProjectPhoto: boundary.uploadProjectPhoto,
  deletePhoto: boundary.deletePhoto,
  removeCapturePhoto: boundary.removeCapturePhoto,
}))
vi.mock('@/lib/actions/attempt-outcome', () => ({
  getStepMedians: vi.fn(async () => ({})), getAttemptOutcome: boundary.getAttemptOutcome,
}))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('@/lib/storage', () => ({ createStorage: () => ({}) }))
vi.mock('@/lib/storage/browser-upload', () => ({ uploadViaTicket: boundary.audioUpload }))
vi.mock('@/lib/capture/blob-store', () => ({
  savePendingCapture: vi.fn(async () => undefined), getPendingCapture: boundary.getPendingCapture,
  deletePendingCapture: vi.fn(async () => undefined), appendInflightChunk: vi.fn(async () => true),
  getInflightCapture: vi.fn(async () => null), deleteInflightCapture: vi.fn(async () => undefined),
  isAvailable: () => false,
}))
vi.mock('@/lib/capture/refine-client', () => ({ requestRefine: boundary.requestRefine, REFINE_MAX_PHOTOS: 5 }))
vi.mock('@/lib/utils/image-compressor', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/utils/image-compressor')>(),
  compressImage: boundary.compressImage,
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

function renderRecorder(refineEstimateId?: string, estimateLanguage: 'en' | 'es' = 'en', draftKey?: string) {
  const project = { id: 'project-1', company_id: 'company-1', name: 'Synthetic project' } as never
  return render(<CaptureRecorder project={project} companyId="company-1" projectId="project-1"
    variant="popup" refineEstimateId={refineEstimateId} estimateLanguage={estimateLanguage} draftKey={draftKey} />)
}

async function startVoice() {
  fireEvent.click(screen.getByTestId('capture-mic'))
  await screen.findByTestId('capture-recording-status')
}

async function stopVoice(elapsedMs = 5000) {
  const before = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(before + elapsedMs)
  try {
    await act(async () => { fireEvent.click(screen.getByTestId('capture-mic')) })
  } finally {
    clock.mockRestore()
  }
}

const firstFailure: EstimateOutcome = { state: 'failed', step: 'transcribe', reason: 'Synthetic failure' }
const emptyOutcome: AttemptOutcome = { state: 'pending', lastStep: null, lastStatus: null, completedSteps: [], activeStepStartedAt: null }

function savedCapture(overrides: Partial<PendingCapture> = {}): PendingCapture {
  return {
    key: 'new:project-1', buffer: new TextEncoder().encode('synthetic audio').buffer, mimeType: 'audio/webm',
    durationSeconds: 10, createdAt: Date.now(),
    dispatch: {
      companyId: 'company-1', projectId: 'project-1', attemptId: 'attempt-1', requestId: 'request-1',
      storagePath: 'company-1/project-1/upload.webm', typedScope: 'Repair gutters', estimateLanguage: 'es',
    },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  boundary.getPendingCapture.mockResolvedValue(null)
  boundary.getAttemptOutcome.mockResolvedValue(emptyOutcome)
  boundary.compressImage.mockResolvedValue(new Blob(['synthetic photo']))
  boundary.deletePhoto.mockResolvedValue({ data: true })
  boundary.removeCapturePhoto.mockResolvedValue({ data: true })
  boundary.createTextRecording.mockResolvedValue({ data: { id: 'recording-1' } })
  boundary.requestRefine.mockResolvedValue({
    ok: true, refined: { summary: 'Updated summary', sections: [] }, instruction: 'Voice note',
  })
  boundary.startRecordingPipeline.mockResolvedValue({ data: { recordingId: 'recording-1', transcribeJobId: 'job-1' } })
  boundary.pollEstimateOutcome.mockImplementation(async ({ attemptId, requestId }) => {
    expect(attemptId).toBeTruthy()
    expect(requestId).toBeTruthy()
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

describe('Capture recorder prelaunch regressions', () => {
  it('keeps a valid revision voice note and opens the review on submit', async () => {
    renderRecorder('estimate-1')
    await startVoice()
    expect(screen.getByTestId('capture-mic')).toHaveTextContent('Finish recording')
    await stopVoice()

    expect(screen.getByTestId('capture-description')).toBeInTheDocument()
    expect(screen.getByTestId('refine-voice-chip')).toBeInTheDocument()
    expect(boundary.requestRefine).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('refine-preview-btn'))
    expect(await screen.findByTestId('refine-review')).toBeInTheDocument()
    expect(boundary.requestRefine).toHaveBeenCalledTimes(1)
    expect(boundary.requestRefine).toHaveBeenCalledWith('estimate-1', expect.objectContaining({
      audio: expect.objectContaining({ type: 'audio/webm', size: 15 }),
      photos: [],
    }))
    expect(boundary.audioUpload).not.toHaveBeenCalled()
    expect(boundary.startRecordingPipeline).not.toHaveBeenCalled()
  })

  it('keeps the composer available after a short refinement recording', async () => {
    renderRecorder('estimate-1')
    await startVoice()
    await stopVoice(0)
    expect(screen.getByTestId('capture-description')).toBeInTheDocument()
    expect(screen.queryByTestId('refine-voice-chip')).toBeNull()
    expect(boundary.requestRefine).not.toHaveBeenCalled()
  })

  it('sends the typed scope and language in one audio dispatch', async () => {
    const scope = 'Exclude the detached garage and replace exactly twelve posts.'
    renderRecorder(undefined, 'es')
    fireEvent.change(screen.getByTestId('capture-description'), { target: { value: scope } })
    await startVoice()
    expect(screen.getByText('Goes with the recording: the typed text')).toBeInTheDocument()
    await stopVoice()

    await waitFor(() => expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(1))
    expect(boundary.startRecordingPipeline).toHaveBeenCalledTimes(1)
    expect(boundary.startRecordingPipeline).toHaveBeenCalledWith(expect.objectContaining({
      typedScope: scope, estimateLanguage: 'es',
    }))
    expect(boundary.audioUpload).toHaveBeenCalledTimes(1)
    expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(1)
    expect(boundary.createTextRecording).not.toHaveBeenCalled()
    expect(boundary.fetch).not.toHaveBeenCalled()
  })

  it('saves typed scope with a photo through one generation dispatch', async () => {
    boundary.uploadProjectPhoto.mockResolvedValueOnce({ data: { id: 'photo-1' } as Photo })
    const { container } = renderRecorder()

    // With only the attachment present, the Generate button confirms that
    // the image has uploaded and is available to the capture.
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['image'], 'walkthrough.png', { type: 'image/png' })] },
    })
    await screen.findByTestId('generate-estimate-btn')
    fireEvent.change(screen.getByTestId('capture-description'), { target: { value: '  Paint the house.  ' } })
    fireEvent.click(screen.getByTestId('generate-estimate-btn'))

    await waitFor(() => expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(1))
    const [{ attemptId, requestId }] = boundary.pollEstimateOutcome.mock.calls[0]
    expect(boundary.createTextRecording).toHaveBeenCalledExactlyOnceWith(
      'project-1', 'Paint the house.', attemptId, { autoGenerateEstimate: true, requestId, estimateLanguage: 'en' },
    )
    expect(boundary.fetch).not.toHaveBeenCalled()
  })

  it('dispatches photo-only generation through the photo analysis route', async () => {
    boundary.uploadProjectPhoto.mockResolvedValueOnce({ data: { id: 'photo-1' } as Photo })
    const { container } = renderRecorder(undefined, 'es')
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['image'], 'walkthrough.png', { type: 'image/png' })] },
    })
    fireEvent.click(await screen.findByTestId('generate-estimate-btn'))

    await waitFor(() => expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(1))
    expect(boundary.fetch).toHaveBeenCalledTimes(1)
    const [url, request] = boundary.fetch.mock.calls[0]
    const [{ attemptId, requestId }] = boundary.pollEstimateOutcome.mock.calls[0]
    expect(url).toBe('/api/analyze-photos')
    expect(request.method).toBe('POST')
    expect(JSON.parse(String(request.body))).toEqual({
      projectId: 'project-1', autoGenerateEstimate: true, estimateLanguage: 'es', attemptId, requestId,
    })
    expect(boundary.createTextRecording).not.toHaveBeenCalled()
  })

  it('cleans up a removed photo after its upload resolves without making it eligible for photo-only generation', async () => {
    let finishUpload: (result: { data: Photo }) => void = () => {}
    boundary.uploadProjectPhoto.mockReturnValueOnce(new Promise((resolve) => { finishUpload = resolve }))
    const { container } = renderRecorder()
    const input = container.querySelector('input[type=file]')
    expect(input).not.toBeNull()
    fireEvent.change(input!, { target: { files: [new File(['image'], 'test.png', { type: 'image/png' })] } })

    await waitFor(() => expect(boundary.uploadProjectPhoto).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('capture-remove-photo'))
    expect(screen.queryByTestId('capture-remove-photo')).toBeNull()
    expect(screen.queryByTestId('generate-estimate-btn')).toBeNull()

    await act(async () => { finishUpload({ data: { id: 'photo-1' } as Photo }) })
    expect(screen.queryByTestId('capture-remove-photo')).toBeNull()
    expect(boundary.removeCapturePhoto).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('generate-estimate-btn')).toBeNull()
    expect(boundary.fetch).not.toHaveBeenCalled()
  })

  it('removes a file during compression without uploading it', async () => {
    let finishCompression!: (blob: Blob) => void
    boundary.compressImage.mockReturnValueOnce(new Promise((resolve) => { finishCompression = resolve }))
    const { container } = renderRecorder()
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['image'], 'test.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(boundary.compressImage).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('capture-remove-photo'))
    await act(async () => { finishCompression(new Blob(['image'])) })
    expect(boundary.uploadProjectPhoto).not.toHaveBeenCalled()
    expect(screen.queryByTestId('generate-estimate-btn')).toBeNull()
  })

  it('waits for an uploading photo to be removed before dispatching typed input', async () => {
    let finishUpload!: (result: { data: Photo }) => void
    let finishDeletion!: (result: { data: boolean }) => void
    boundary.uploadProjectPhoto.mockReturnValueOnce(new Promise((resolve) => { finishUpload = resolve }))
    boundary.removeCapturePhoto.mockReturnValueOnce(new Promise((resolve) => { finishDeletion = resolve }))
    const { container } = renderRecorder()
    fireEvent.change(screen.getByTestId('capture-description'), { target: { value: 'Paint the house.' } })
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['image'], 'test.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(boundary.uploadProjectPhoto).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('capture-remove-photo'))
    fireEvent.click(screen.getByTestId('generate-estimate-btn'))

    expect(boundary.createTextRecording).not.toHaveBeenCalled()
    await act(async () => { finishUpload({ data: { id: 'late-photo' } as Photo }) })
    expect(boundary.removeCapturePhoto).toHaveBeenCalledTimes(1)
    expect(boundary.createTextRecording).not.toHaveBeenCalled()
    await act(async () => { finishDeletion({ data: true }) })
    expect(boundary.createTextRecording).toHaveBeenCalledTimes(1)
  })

  it('uses the upload identity to clean up a removal even after the upload reply is lost', async () => {
    let failUpload!: (error: Error) => void
    boundary.uploadProjectPhoto.mockReturnValueOnce(new Promise((_resolve, reject) => { failUpload = reject }))
    const { container } = renderRecorder()
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['image'], 'test.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(boundary.uploadProjectPhoto).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('capture-remove-photo'))
    await act(async () => { failUpload(new Error('Lost response')) })

    expect(boundary.uploadProjectPhoto).toHaveBeenCalledWith('project-1', expect.any(FormData), 0, expect.any(String))
    expect(boundary.removeCapturePhoto).toHaveBeenCalledWith(
      'project-1', (boundary.uploadProjectPhoto.mock.calls[0] as unknown[])[3],
    )
    expect(screen.queryByTestId('generate-estimate-btn')).toBeNull()
  })

  it('stops dispatch after failed removal and retries deletion before generating', async () => {
    boundary.uploadProjectPhoto.mockResolvedValueOnce({ data: { id: 'photo-1' } as Photo })
    boundary.removeCapturePhoto.mockResolvedValueOnce({ error: 'Storage temporarily unavailable' })
      .mockResolvedValueOnce({ error: 'Storage temporarily unavailable' })
    const { container } = renderRecorder()
    fireEvent.change(screen.getByTestId('capture-description'), { target: { value: 'Paint the house.' } })
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['image'], 'test.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(boundary.uploadProjectPhoto).toHaveBeenCalledTimes(1))
    await act(async () => { fireEvent.click(screen.getByTestId('capture-remove-photo')) })
    fireEvent.click(screen.getByTestId('generate-estimate-btn'))
    expect(await screen.findByText('Failed to remove photo')).toBeInTheDocument()
    expect(boundary.createTextRecording).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
    await waitFor(() => expect(boundary.createTextRecording).toHaveBeenCalledTimes(1))
    expect(boundary.removeCapturePhoto).toHaveBeenCalledTimes(3)
  })

  it('uses a new request under the same attempt ID after a confirmed failure', async () => {
    boundary.pollEstimateOutcome.mockResolvedValueOnce(firstFailure)
    renderRecorder()
    fireEvent.change(screen.getByTestId('capture-description'), { target: { value: 'Keep the posts.' } })
    await startVoice()
    await stopVoice()

    fireEvent.click(await screen.findByRole('button', { name: /retry/i }))
    await waitFor(() => expect(boundary.startRecordingPipeline).toHaveBeenCalledTimes(2))
    const [first, second] = boundary.startRecordingPipeline.mock.calls.map(([input]) => input)
    expect(first.attemptId).toBeTruthy()
    expect(second.attemptId).toBe(first.attemptId)
    expect(second.requestId).not.toBe(first.requestId)
    expect(second.recordingId).toBe('recording-1')
    expect(second.typedScope).toBe(first.typedScope)
    expect(second.typedScope).toBe('Keep the posts.')
    expect(boundary.audioUpload).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(2))
    expect(boundary.pollEstimateOutcome.mock.calls.map(([options]) => options.requestId)).toEqual([first.requestId, second.requestId])
  })

  it('re-watches an accepted audio request following a polling timeout', async () => {
    boundary.pollEstimateOutcome.mockResolvedValueOnce({ state: 'timeout' })
    renderRecorder()
    await startVoice()
    await stopVoice()

    fireEvent.click(await screen.findByRole('button', { name: /check status/i }))
    await waitFor(() => expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(2))
    expect(boundary.startRecordingPipeline).toHaveBeenCalledTimes(1)
    expect(boundary.audioUpload).toHaveBeenCalledTimes(1)
    const [first, second] = boundary.pollEstimateOutcome.mock.calls.map(([options]) => options)
    expect(second.requestId).toBe(first.requestId)
  })

  it('only checks status after a watchdog report', async () => {
    boundary.pollEstimateOutcome.mockResolvedValueOnce({
      state: 'failed', step: 'transcribe', reason: 'Watchdog timeout', retrySameRequest: true,
    })
    renderRecorder()
    await startVoice()
    await stopVoice()

    fireEvent.click(await screen.findByRole('button', { name: /check status/i }))
    await waitFor(() => expect(boundary.pollEstimateOutcome).toHaveBeenCalledTimes(2))
    const [first, second] = boundary.pollEstimateOutcome.mock.calls.map(([input]) => input)
    expect(second.requestId).toBe(first.requestId)
    expect(boundary.startRecordingPipeline).toHaveBeenCalledTimes(1)
    expect(boundary.audioUpload).toHaveBeenCalledTimes(1)
  })

  it('resubmits the same uploaded audio and request after an uncertain dispatch response', async () => {
    boundary.startRecordingPipeline.mockRejectedValueOnce(new Error('Lost response'))
    renderRecorder()
    fireEvent.change(screen.getByTestId('capture-description'), { target: { value: 'Keep the posts.' } })
    await startVoice()
    await stopVoice()

    fireEvent.click(await screen.findByRole('button', { name: /retry/i }))
    await waitFor(() => expect(boundary.startRecordingPipeline).toHaveBeenCalledTimes(2))
    expect(boundary.startRecordingPipeline.mock.calls[1][0]).toEqual(boundary.startRecordingPipeline.mock.calls[0][0])
    expect(boundary.audioUpload).toHaveBeenCalledTimes(1)
  })

  it.each<AttemptOutcome>([
    { state: 'completed', estimateId: 'original-estimate' },
    { state: 'paused', next: 'generate_estimate', expiresAt: null, completedSteps: ['transcribe'] },
    { ...emptyOutcome, dispatched: true },
  ])('reattaches a known $state request before any upload or dispatch gate', async (outcome) => {
    boundary.getPendingCapture.mockResolvedValueOnce(savedCapture())
    boundary.getAttemptOutcome.mockResolvedValueOnce(outcome)
    renderRecorder(undefined, 'en', 'new')

    fireEvent.click(await screen.findByTestId('capture-resume-upload'))
    await waitFor(() => expect(boundary.pollEstimateOutcome).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1', attemptId: 'attempt-1', requestId: 'request-1',
    })))
    expect(boundary.getAttemptOutcome).toHaveBeenCalledWith('attempt-1', 'request-1', 'project-1')
    expect(boundary.audioUpload).not.toHaveBeenCalled()
    expect(boundary.startRecordingPipeline).not.toHaveBeenCalled()
  })

  it('preserves the original scope and language when the saved request has no dispatched work', async () => {
    boundary.getPendingCapture.mockResolvedValueOnce(savedCapture())
    renderRecorder(undefined, 'en', 'new')

    fireEvent.click(await screen.findByTestId('capture-resume-upload'))
    await waitFor(() => expect(boundary.startRecordingPipeline).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1', attemptId: 'attempt-1', requestId: 'request-1',
      storagePath: 'company-1/project-1/upload.webm', typedScope: 'Repair gutters', estimateLanguage: 'es',
    })))
    expect(boundary.getAttemptOutcome).toHaveBeenCalledBefore(boundary.startRecordingPipeline)
    expect(boundary.audioUpload).not.toHaveBeenCalled()
  })

  it('leaves the capture saved when it cannot verify whether the request was dispatched', async () => {
    boundary.getPendingCapture.mockResolvedValueOnce(savedCapture())
    boundary.getAttemptOutcome.mockResolvedValueOnce({ ...emptyOutcome, recoveryUnknown: true })
    renderRecorder(undefined, 'en', 'new')

    fireEvent.click(await screen.findByTestId('capture-resume-upload'))

    expect(await screen.findByText('Could not check this recording. Please try again.')).toBeVisible()
    expect(boundary.audioUpload).not.toHaveBeenCalled()
    expect(boundary.startRecordingPipeline).not.toHaveBeenCalled()
  })

  it('offers the original project for a mismatched shared-key recording without dispatching it', async () => {
    const pending = savedCapture({ key: 'new' })
    pending.dispatch!.projectId = 'original-project'
    boundary.getPendingCapture.mockResolvedValueOnce(null).mockResolvedValueOnce(pending)
    renderRecorder(undefined, 'en', 'new')

    expect(await screen.findByRole('link', { name: 'Open original project' })).toHaveAttribute('href', '/projects/original-project?modal=new-project')
    expect(screen.queryByTestId('capture-resume-upload')).toBeNull()
    expect(boundary.startRecordingPipeline).not.toHaveBeenCalled()
  })

  it('offers a download instead of dispatching legacy shared-key audio without a project', async () => {
    boundary.getPendingCapture.mockResolvedValueOnce(null).mockResolvedValueOnce(savedCapture({ key: 'new', dispatch: undefined }))
    renderRecorder(undefined, 'en', 'new')

    expect(await screen.findByRole('button', { name: 'Download recording' })).toBeVisible()
    expect(screen.queryByTestId('capture-resume-upload')).toBeNull()
    expect(boundary.startRecordingPipeline).not.toHaveBeenCalled()
  })
})
