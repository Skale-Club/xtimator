import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BreadcrumbProvider } from '@/components/app-shell/breadcrumb-context'
import { EditorTopBar } from '@/components/workspace/editor-frame/editor-top-bar'
import { WorkspaceSkeletonFrame } from '@/components/workspace/editor-frame/workspace-skeleton-frame'
import { ProjectHeader } from '@/components/workspace/project-header'
import type { ProjectDetail } from '@/lib/queries/project'
import { noticeText } from '../../helpers/localized-notice'

const { currentFrame, refresh, renameProject, toastError, toastSuccess } = vi.hoisted(() => ({
  currentFrame: vi.fn<() => 'v1' | 'v2'>(),
  refresh: vi.fn(),
  renameProject: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}))
vi.mock('@/components/workspace/editor-frame/frame', () => ({ useEditorFrame: currentFrame }))
vi.mock('@/components/workspace/edit-estimate-header-button', () => ({ EditEstimateHeaderButton: () => null }))
vi.mock('@/lib/actions/project', () => ({ renameProjectAction: renameProject }))

const project: ProjectDetail = {
  id: 'project-one',
  company_id: 'company-one',
  name: 'Porch railing',
  project_type: null,
  status: 'draft',
  target_budget: null,
  total: 0,
  created_at: '2026-11-24T00:00:00Z',
  needs_details: null,
  client: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  renameProject.mockResolvedValue({ data: { renamed: true } })
})
afterEach(cleanup)

describe('project title while the workspace streams', () => {
  it.each(['v1', 'v2'] as const)('keeps the %s fallback read-only in server markup and mounted UI', frame => {
    currentFrame.mockReturnValue(frame)
    const fallback = (
      <BreadcrumbProvider>
        <WorkspaceSkeletonFrame project={project}><p>Loading editor</p></WorkspaceSkeletonFrame>
      </BreadcrumbProvider>
    )
    const initial = document.createElement('div')
    initial.innerHTML = renderToString(fallback)
    expect(initial.querySelector<HTMLButtonElement>('button[aria-label="Rename project"]')?.disabled).toBe(true)

    render(fallback)
    const rename = screen.getByRole<HTMLButtonElement>('button', { name: 'Rename project' })
    const title = screen.getByRole('heading', { name: project.name })
    expect(rename.disabled).toBe(true)
    expect(title.classList.contains('cursor-pointer')).toBe(false)
    expect(screen.getByText('Loading editor').closest('[aria-busy="true"]')).toBeTruthy()
    fireEvent.click(rename)
    fireEvent.click(title)
    expect(screen.queryByRole('textbox', { name: 'Project name' })).toBeNull()
    expect(renameProject).not.toHaveBeenCalled()
    if (frame === 'v2') {
      expect(screen.getByRole('link', { name: 'Back to projects' }).getAttribute('href')).toBe('/projects')
    }
  })

  it.each(['v1', 'v2'] as const)('restores focus after keyboard cancel, no-op and save in the loaded %s header', async frame => {
    render(
      <BreadcrumbProvider>
        {frame === 'v2' ? <EditorTopBar project={project} /> : <ProjectHeader project={project} />}
      </BreadcrumbProvider>,
    )
    const rename = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Rename project' })
    const enterEdit = () => {
      fireEvent.click(rename())
      const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Project name' })
      expect(input.value).toBe(project.name)
      expect(document.activeElement).toBe(input)
      return input
    }

    expect(rename().disabled).toBe(false)
    const cancelled = enterEdit()
    fireEvent.change(cancelled, { target: { value: 'Discard this draft' } })
    fireEvent.keyDown(cancelled, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: project.name })).toBeTruthy()
    expect(document.activeElement).toBe(rename())
    expect(renameProject).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()

    fireEvent.keyDown(enterEdit(), { key: 'Enter' })
    expect(document.activeElement).toBe(rename())
    expect(renameProject).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()

    const input = enterEdit()
    fireEvent.change(input, { target: { value: 'Replace porch railing' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByRole('heading', { name: 'Replace porch railing' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(rename()))
    expect(renameProject).toHaveBeenCalledExactlyOnceWith(project.id, 'Replace porch railing')
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    const [message, options] = toastSuccess.mock.calls[0]
    expect(noticeText(message, 'en')).toBe('Changes saved')
    expect(noticeText(message, 'pt')).toBe('Alterações salvas')
    expect(options).toEqual({
      id: 'project-saved-project-one', duration: 2500, position: 'top-center',
    })
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  })

  it('keeps a rejected rename in edit mode and never confirms the pending or failed request', async () => {
    let resolveRename!: (result: { error: string }) => void
    renameProject.mockReturnValueOnce(new Promise<{ error: string }>((resolve) => {
      resolveRename = resolve
    }))
    render(<BreadcrumbProvider><EditorTopBar project={project} /></BreadcrumbProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Rename project' }))
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Project name' })
    fireEvent.change(input, { target: { value: 'Replace porch railing' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(renameProject).toHaveBeenCalledTimes(1)
    expect(toastSuccess).not.toHaveBeenCalled()

    await act(async () => resolveRename({ error: 'Rename rejected' }))
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(noticeText(toastError.mock.calls[0][0], 'en')).toBe('Failed to rename project. Please try again.')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(input.value).toBe(project.name)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('keeps focus on the next control when leaving the input saves the draft', async () => {
    render(
      <BreadcrumbProvider>
        <EditorTopBar project={project} />
        <button type="button">Next control</button>
      </BreadcrumbProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Rename project' }))
    const input = screen.getByRole('textbox', { name: 'Project name' })
    fireEvent.change(input, { target: { value: 'Replace porch railing' } })
    const next = screen.getByRole('button', { name: 'Next control' })
    act(() => next.focus())

    expect(await screen.findByRole('heading', { name: 'Replace porch railing' })).toBeTruthy()
    expect(renameProject).toHaveBeenCalledExactlyOnceWith(project.id, 'Replace porch railing')
    expect(document.activeElement).toBe(next)
  })
})
