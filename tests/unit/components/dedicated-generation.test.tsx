import { webcrypto } from 'node:crypto'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TextDescribe } from '@/components/projects/text-describe'
import { PhotosInput } from '@/components/projects/photos-input'
import { getAttemptOutcome } from '@/lib/actions/attempt-outcome'
import { createTextRecording } from '@/lib/actions/recording'
import type { Photo } from '@/lib/queries/photo'
import type { ProjectDetail } from '@/lib/queries/project'
import { renderToString } from 'react-dom/server'
import { noticeText } from '../../helpers/localized-notice'
import '@testing-library/jest-dom/vitest'

const { push, errorToast, billingToast } = vi.hoisted(() => ({
  push: vi.fn(), errorToast: vi.fn(), billingToast: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('sonner', () => ({ toast: { error: errorToast } }))
vi.mock('@/lib/billing/block-toast', () => ({ showBillingBlockToast: billingToast }))
vi.mock('@/lib/actions/recording', () => ({ createTextRecording: vi.fn(async () => ({ data: { id: 'recording-1' } })) }))
vi.mock('@/lib/actions/attempt-outcome', () => ({ getAttemptOutcome: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: vi.fn(() => { throw new Error('The journal is the completion source') }) }))
vi.mock('@/components/workspace/photos/photo-drop-zone', () => ({
  PhotoDropZone: ({ onPhotosUploaded }: { onPhotosUploaded: (photos: Photo[]) => void }) => (
    <button onClick={() => onPhotosUploaded([{ id: 'photo-1' } as Photo])}>Upload a photo</button>
  ),
}))

const project: ProjectDetail = {
  id: 'project-1', company_id: 'company-1', name: 'Fence repair', project_type: null,
  status: 'draft', target_budget: null, total: 1000, created_at: '2026-01-01', needs_details: null, client: null,
}

beforeEach(() => {
  sessionStorage.clear()
  vi.clearAllMocks()
  billingToast.mockReturnValue(true)
  vi.mocked(getAttemptOutcome).mockReset()
  vi.stubGlobal('crypto', { randomUUID: () => webcrypto.randomUUID(), subtle: webcrypto.subtle })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const textForm = <TextDescribe project={project} projectId={project.id} companyId={project.company_id} />
const photoForm = <PhotosInput project={project} projectId={project.id} companyId={project.company_id} />
const props = { projectId: project.id }
const savedDescription = 'Replace two fence posts'
const fillDescription = (value: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Job Description' }), { target: { value } })
}
const generate = (name = 'Save & Generate Estimate') => {
  fireEvent.click(screen.getByRole('button', { name }))
}

function mockDispatch(reply: (count: number) => Response) {
  const posted: { attemptId: string; requestId: string; projectId: string; inputType: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== '/api/generate-estimate' || typeof init?.body !== 'string') throw new Error('Unexpected request')
    posted.push(JSON.parse(init.body))
    return reply(posted.length)
  }))
  return posted
}

const accepted = () => Response.json({ jobId: 'accepted-test-job' }, { status: 202 })
const complete = { state: 'completed', estimateId: 'estimate-2' } as const
const failed = { state: 'failed', step: 'generate_estimate', reason: 'Could not save the estimate' } as const

it('keeps the server-rendered description inert until its change handler hydrates', async () => {
  const element = <TextDescribe project={project} projectId={project.id} companyId={project.company_id} />
  const container = document.createElement('div')
  container.innerHTML = renderToString(element)
  document.body.append(container)
  try {
    expect(container.querySelector('textarea')).toBeDisabled()
    expect(container.querySelector('button')).toBeDisabled()

    render(element, { container, hydrate: true })
    const description = screen.getByRole('textbox', { name: 'Job Description' })
    await waitFor(() => expect(description).toBeEnabled())
    fireEvent.change(description, { target: { value: 'Replace two cedar fence posts' } })
    expect(description).toHaveValue('Replace two cedar fence posts')
    expect(screen.getByRole('button', { name: 'Save & Generate Estimate' })).toBeEnabled()
  } finally {
    container.remove()
  }
})

it.each([false, true])('uses a new request after a terminal failure (revised source: %s)', async (revised) => {
  const posted = mockDispatch(accepted)
  vi.mocked(getAttemptOutcome).mockImplementation(async (_attemptId, requestId) =>
    requestId === posted[0]?.requestId ? failed : complete,
  )

  render(textForm)
  fillDescription(savedDescription)
  generate()
  await waitFor(() => expect(errorToast).toHaveBeenCalledOnce())
  expect(noticeText(errorToast.mock.calls[0][0], 'en')).toBe('Failed to generate estimate')
  expect(push).not.toHaveBeenCalled()

  if (revised) fillDescription('Replace three fence posts and the gate latch')
  generate()
  await waitFor(() => expect(push).toHaveBeenCalledExactlyOnceWith('/projects/project-1?tab=estimate&estimate=estimate-2'))
  expect(posted).toHaveLength(2)
  expect(posted[1].requestId).not.toEqual(posted[0].requestId)
  expect(posted[1].attemptId === posted[0].attemptId).toBe(!revised)
  expect(createTextRecording).toHaveBeenCalledTimes(revised ? 2 : 1)
  expect(vi.mocked(getAttemptOutcome).mock.calls).toEqual(
    posted.map(({ attemptId, requestId }) => [attemptId, requestId, project.id]),
  )
})

it.each([
  ['disconnect', () => { throw new TypeError('Connection lost after send') }],
  ['gateway error', () => new Response('Gateway timeout', { status: 504 })],
] as const)('recovers a submitted description after reload and %s without saving or sending again', async (_failure, reply) => {
  const posted = mockDispatch(reply)
  vi.mocked(getAttemptOutcome).mockResolvedValue(complete)
  const { unmount } = render(textForm)
  fillDescription(savedDescription)
  generate()
  await screen.findByRole('button', { name: 'Check estimate status' })
  expect(posted).toHaveLength(1)
  expect(createTextRecording).toHaveBeenCalledExactlyOnceWith(project.id, savedDescription, posted[0].attemptId, { requestId: posted[0].requestId })
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).not.toContain(savedDescription)
  unmount()

  render(textForm)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check estimate status' })).toBeEnabled())
  // Editing a draft cannot replace the request that may already be running.
  fillDescription('An unrelated revision typed after reload')
  generate('Check estimate status')
  await waitFor(() => expect(push).toHaveBeenCalledExactlyOnceWith('/projects/project-1?tab=estimate&estimate=estimate-2'))
  expect(getAttemptOutcome).toHaveBeenCalledExactlyOnceWith(posted[0].attemptId, posted[0].requestId, project.id)
  expect(posted).toHaveLength(1)
  expect(createTextRecording).toHaveBeenCalledOnce()
})

it('lets an explicit preflight billing rejection retry the same description after credits are restored', async () => {
  const posted = mockDispatch((count) => count === 1
    ? Response.json({ error: 'plan_limit_reached', state: 'out_of_credits' }, { status: 402 })
    : accepted())
  vi.mocked(getAttemptOutcome).mockResolvedValue(complete)
  render(textForm)
  fillDescription(savedDescription)
  generate()
  await waitFor(() => expect(billingToast).toHaveBeenCalledWith('out_of_credits', expect.anything(), expect.any(Function)))
  expect(getAttemptOutcome).not.toHaveBeenCalled()
  expect(errorToast).not.toHaveBeenCalled()

  generate()
  await waitFor(() => expect(push).toHaveBeenCalledOnce())
  expect(posted).toHaveLength(2)
  expect(posted[0]).toMatchObject({ ...props, inputType: 'manual_text' })
  expect(posted[1]).toEqual(posted[0])
  expect(createTextRecording).toHaveBeenCalledOnce()
})

it('resumes the same photo request across a credit pause and a watchdog timeout', async () => {
  const posted = mockDispatch(accepted)
  vi.mocked(getAttemptOutcome)
    .mockResolvedValueOnce({ state: 'paused', next: 'generate_estimate', expiresAt: null, completedSteps: [] })
    .mockResolvedValueOnce({ ...failed, reason: 'Timed out', retrySameRequest: true })
    .mockResolvedValueOnce(complete)

  const { unmount } = render(photoForm)
  fireEvent.click(screen.getByRole('button', { name: 'Upload a photo' }))
  generate('Generate from Photos')
  await waitFor(() => expect(billingToast).toHaveBeenCalledWith('out_of_credits', expect.anything(), expect.any(Function)))
  unmount()

  render(photoForm)
  generate('Check estimate status')
  await waitFor(() => expect(errorToast).toHaveBeenCalledOnce())
  expect(noticeText(errorToast.mock.calls[0][0], 'en')).toBe('Failed to generate estimate')
  generate('Check estimate status')
  await waitFor(() => expect(push).toHaveBeenCalledOnce())
  expect(posted).toHaveLength(1)
  expect(posted[0]).toMatchObject({ ...props, inputType: 'photo' })
  expect(vi.mocked(getAttemptOutcome).mock.calls).toEqual(
    Array.from({ length: 3 }, () => [posted[0].attemptId, posted[0].requestId, project.id]),
  )
})

it('keeps a revised draft and follows the original request after an unreadable status and poll timeout', async () => {
  vi.useFakeTimers()
  try {
    const posted = mockDispatch(accepted)
    const firstRead = Promise.withResolvers<void>()
    vi.mocked(getAttemptOutcome).mockImplementationOnce(async () => {
      firstRead.resolve()
      return { state: 'pending', lastStep: null, lastStatus: null, completedSteps: [], activeStepStartedAt: null, recoveryUnknown: true }
    }).mockResolvedValueOnce({ ...failed, reason: 'Timed out', retrySameRequest: true })

    render(textForm)
    fillDescription(savedDescription)
    await act(async () => {
      generate()
      await firstRead.promise
    })
    vi.setSystemTime(Date.now() + 6 * 60_000)
    await act(() => vi.advanceTimersByTimeAsync(2_500))
    expect(errorToast).toHaveBeenCalledOnce()
    expect(noticeText(errorToast.mock.calls[0][0], 'en')).toBe(
      'Your description is saved. Check the estimate status again or open the project.',
    )

    const revision = 'Use four posts and a wider gate'
    fillDescription(revision)
    await act(async () => generate('Check estimate status'))
    expect(errorToast).toHaveBeenCalledTimes(2)
    expect(noticeText(errorToast.mock.calls[1][0], 'en')).toBe('Failed to generate estimate')
    expect(screen.getByRole('textbox', { name: 'Job Description' })).toHaveValue(revision)
    expect(posted).toHaveLength(1)
    expect(createTextRecording).toHaveBeenCalledOnce()
    expect(vi.mocked(getAttemptOutcome).mock.calls).toEqual(
      Array.from({ length: 2 }, () => [posted[0].attemptId, posted[0].requestId, project.id]),
    )
  } finally {
    vi.useRealTimers()
  }
})
