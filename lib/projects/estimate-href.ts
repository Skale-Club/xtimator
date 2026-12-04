const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isEstimateLinkId(id: string): boolean {
  return UUID_PATTERN.test(id)
}

export function projectEstimateHref(projectId: string, estimateId: string): string {
  return `/projects/${encodeURIComponent(projectId)}?tab=estimate&estimate=${encodeURIComponent(estimateId)}`
}
