import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectRowActions } from '@/components/projects/project-row-actions'
import { noticeText } from '../../helpers/localized-notice'

const { duplicate, refresh, success, error, readOnly } = vi.hoisted(() => ({
  duplicate: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  readOnly: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('sonner', () => ({ toast: { success, error } }))
vi.mock('@/lib/actions/project', () => ({
  archiveProjectAction: vi.fn(),
  unarchiveProjectAction: vi.fn(),
  deleteProjectAction: vi.fn(),
  duplicateProjectAction: duplicate,
}))
vi.mock('@/components/billing/billing-state-context', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/billing/billing-state-context')>(),
  useManualEstimateAccess: () => !readOnly(),
}))
vi.mock('@/components/projects/project-cover-dialog', () => ({ ProjectCoverDialog: () => null }))

beforeEach(() => {
  vi.clearAllMocks()
  readOnly.mockReturnValue(false)
  duplicate.mockResolvedValue({ data: { id: 'copy' } })
})
afterEach(cleanup)

function openActions(status: 'active' | 'archived' = 'active') {
  render(<ProjectRowActions projectId="original" projectName="Garage" status={status} />)
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions' }), { button: 0, ctrlKey: false })
}

describe('project duplication from Projects', () => {
  it('duplicates an active project and refreshes the list after success', async () => {
    openActions()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(duplicate).toHaveBeenCalledExactlyOnceWith('original')
    expect(success).toHaveBeenCalledOnce()
    const [message] = success.mock.calls[0]
    expect(noticeText(message, 'en')).toBe('Project duplicated')
    expect(noticeText(message, 'pt')).toBe('Projeto duplicado')
    expect(noticeText(message, 'es')).toBe('Proyecto duplicado')
  })

  it.each([
    ['archived', false],
    ['active', true],
  ] as const)('omits duplication for %s projects with read-only=%s', (status, readOnlyState) => {
    readOnly.mockReturnValue(readOnlyState)
    openActions(status)
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull()
    expect(duplicate).not.toHaveBeenCalled()
  })
})
