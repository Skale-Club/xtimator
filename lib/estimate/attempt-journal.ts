type AttemptJournalRow = {
  step: string
  status: string
  error_code?: string | null
  created_at?: string
  metadata?: Record<string, unknown> | null
}

export function journalRequestId(row: AttemptJournalRow): string | undefined {
  const id = row.metadata?.requestId
  return typeof id === 'string' && id ? id : undefined
}

export const POST_PERSIST_FAILURE = 'post_persist_failed'

export function hasPersistedResult(row: AttemptJournalRow): boolean {
  return row.step === 'generate_estimate' && row.metadata?.persistedResult === true
}

export function activeCreditPause<T extends AttemptJournalRow>(rows: T[]): T | undefined {
  const generation = rows.findLast((row) => row.step === 'generate_estimate' && row.status !== 'failed')
  if (generation?.status === 'started' && generation.error_code === 'awaiting_credits') return generation
}

export function latestAttemptFailure<T extends AttemptJournalRow>(rows: T[]): T | undefined {
  const lastWork = rows.findLast((row) => row.status !== 'failed')
  return rows.findLast((row) => {
    if (row.status !== 'failed' || row.error_code === 'client_reported') return false
    if (row.error_code !== 'watchdog_timeout') return true
    const stalledSince = row.metadata?.stalledSince
    return !lastWork?.created_at || typeof stalledSince !== 'string' || lastWork.created_at <= stalledSince
  })
}

/** Rows are ordered oldest first. A late event does not make an old request current. */
export function currentAttemptRows<T extends AttemptJournalRow>(rows: T[], requestId?: string): T[] {
  if (!requestId) {
    const seen = new Set<string>()
    for (const row of rows) {
      const id = journalRequestId(row)
      if (id && !seen.has(id)) {
        seen.add(id)
        requestId = id
      }
    }
  }
  if (requestId) return rows.filter((row) => journalRequestId(row) === requestId)

  // Before request IDs were journaled, a fresh step start after a real
  // terminal row is the only recorded boundary between retries.
  let terminal = -1
  let first = 0
  for (const [index, row] of rows.entries()) {
    if (row.status === 'started' && !row.error_code && !row.metadata?.phase && !row.metadata?.resumed && terminal >= first) {
      first = terminal + 1
    }
    if ((row.status === 'failed' && row.error_code !== 'client_reported') ||
      (row.step === 'generate_estimate' && row.status === 'succeeded')) {
      terminal = index
    }
  }
  return rows.slice(first)
}
