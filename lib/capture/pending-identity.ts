import type { CaptureBinding, PendingCapture } from './blob-store'

export const LEGACY_NEW_CAPTURE_KEY = 'new'
export const PENDING_CAPTURE_MAX_AGE_MS = 24 * 60 * 60 * 1000

export function newCaptureKey(projectId: string): string {
  return `${LEGACY_NEW_CAPTURE_KEY}:${projectId}`
}

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const TICKET_KEY = new RegExp(`^(${UUID})/(${UUID})/${UUID}\\.(?:webm|mp4|ogg)$`, 'i')

export function pendingCaptureBinding(capture: PendingCapture): CaptureBinding | undefined {
  const dispatch = capture.dispatch
  if (dispatch?.companyId && dispatch.projectId) {
    return { companyId: dispatch.companyId, projectId: dispatch.projectId }
  }
  if (dispatch?.companyId || dispatch?.projectId) return undefined
  // Prior versions did not store project identity. Only the server-issued
  // ticket format can identify the original project for a shared-key capture.
  if (dispatch?.storagePath) {
    const ticket = TICKET_KEY.exec(dispatch.storagePath)
    return ticket ? { companyId: ticket[1], projectId: ticket[2] } : undefined
  }
  return capture.binding
}

export function canResumeCapture(capture: PendingCapture, companyId: string, projectId: string): boolean {
  const binding = pendingCaptureBinding(capture)
  if (binding) return binding.companyId === companyId && binding.projectId === projectId
  if (capture.dispatch?.storagePath || capture.dispatch?.projectId || capture.dispatch?.companyId) return false
  return [projectId, `capture:${projectId}`, `popup:${projectId}`, `edit:${projectId}`, newCaptureKey(projectId)].includes(capture.key)
}
