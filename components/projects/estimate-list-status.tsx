'use client'

import { useState } from 'react'
import { Check, Flame, PenLine, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/i18n/use-translation'
import { formatDate } from '@/lib/utils/format-date'
import { fillTemplate, relativeTimeParts } from '@/lib/utils/relative-time-key'
import { INTEREST_REASON_LABELS } from '@/lib/estimate/analytics/contracts'
import type { EstimateListStatus } from '@/lib/queries/estimate-list-status'
import { EstimateAnalyticsDrawer } from '@/components/workspace/estimate/analytics/estimate-analytics-drawer'

/** Translated "2h ago" / "Nov 6" for an ISO time. */
export function useRelativeLabel() {
  const { t } = useTranslation()
  return (iso: string | null | undefined): string => {
    if (!iso) return ''
    const parts = relativeTimeParts(iso)
    if (parts.key === null) return parts.date
    return fillTemplate(t(parts.key), { n: parts.n })
  }
}

/** One line that says where the estimate stands, for the icon's tooltip and accessible name. */
export function useEstimateStatusSummary() {
  const { t } = useTranslation()
  const relative = useRelativeLabel()
  return (status: EstimateListStatus): string => {
    let main: string
    if (status.state === 'accepted' || status.state === 'declined') {
      const name = status.state === 'accepted' ? t('Accepted') : t('Declined')
      const date = status.respondedAt ? formatDate(status.respondedAt, { month: 'short', day: 'numeric' }) : ''
      main = date ? `${name} · ${date}` : name
    } else if (status.state === 'viewed') {
      const ago = relative(status.lastViewedAt)
      main = `${t('Viewed')} ${status.views}×${ago ? ` · ${ago}` : ''}`
    } else {
      main = t('Not opened yet')
    }
    const extra: string[] = []
    if (status.signStarted) extra.push(t('Started signing'))
    if (status.hot) {
      const reasons = status.hotReasons.map((r) => t(INTEREST_REASON_LABELS[r]))
      extra.push(reasons.length ? `${t('Hot')}: ${reasons.join(', ')}` : t('Hot'))
    }
    return [main, ...extra].join(' · ')
  }
}

interface Signal {
  /** Filled bars, 0 to 3. */
  level: 0 | 1 | 2 | 3
  tone: string
  glyph: { Icon: typeof Check; testId: string } | null
  showCount: boolean
}

/** What the icon says, strongest first: the answer, then signing, then Hot, then how often it was opened. */
function estimateSignal(status: EstimateListStatus): Signal {
  if (status.state === 'accepted') {
    return { level: 3, tone: 'text-[hsl(var(--success))]', glyph: { Icon: Check, testId: 'glyph-accepted' }, showCount: false }
  }
  if (status.state === 'declined') {
    return { level: 3, tone: 'text-[hsl(var(--destructive-text))]', glyph: { Icon: X, testId: 'glyph-declined' }, showCount: false }
  }
  if (status.signStarted) {
    return { level: 3, tone: 'text-orange-500', glyph: { Icon: PenLine, testId: 'glyph-signing' }, showCount: false }
  }
  if (status.hot) return { level: 3, tone: 'text-orange-500', glyph: { Icon: Flame, testId: 'glyph-hot' }, showCount: true }
  if (status.state === 'viewed') return { level: status.views > 1 ? 2 : 1, tone: 'text-primary', glyph: null, showCount: true }
  return { level: 0, tone: 'text-muted-foreground', glyph: null, showCount: false }
}

const BAR_HEIGHTS = ['h-1.5', 'h-[11px]', 'h-4']

/**
 * Projects list analytics button (beside the row menu on desktop, above it on
 * the phone card). Three bars fill up with the client's interest; the color and
 * the small glyph say what happened and the number counts opens. A click opens
 * the estimate's analytics drawer over the list. Renders an empty slot when the
 * project has no estimate yet, so the row menus stay aligned.
 */
export function EstimateAnalyticsButton({
  status,
  clientName,
  className,
}: {
  status: EstimateListStatus | null | undefined
  clientName?: string | null
  className?: string
}) {
  const { t } = useTranslation()
  const summarize = useEstimateStatusSummary()
  const [open, setOpen] = useState(false)

  if (!status || !status.estimateId) return <span aria-hidden className={cn('inline-block h-9 w-16 shrink-0', className)} />

  const summary = summarize(status)
  const signal = estimateSignal(status)

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
        title={summary}
        aria-label={`${t('Estimate analytics')}: ${summary}`}
        data-testid="estimate-analytics-button"
        data-state={status.state}
        data-level={signal.level}
        className={cn(
          'inline-flex h-9 w-16 shrink-0 items-center gap-1 rounded-lg px-1.5 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          signal.tone,
          className,
        )}
      >
        <span aria-hidden className="inline-flex h-4 shrink-0 items-end gap-0.5">
          {BAR_HEIGHTS.map((height, i) => (
            <span
              key={height}
              className={cn('w-1 rounded-[1px]', height, i < signal.level ? 'bg-current' : 'bg-muted-foreground/40')}
            />
          ))}
        </span>
        {signal.glyph && (
          <signal.glyph.Icon aria-hidden data-testid={signal.glyph.testId} className="size-3.5 shrink-0" strokeWidth={2.5} />
        )}
        {signal.showCount && (
          <span aria-hidden data-testid="estimate-analytics-count" className="text-xs font-semibold leading-none tabular-nums">
            {status.views > 99 ? '99+' : `${status.views}×`}
          </span>
        )}
      </button>
      {open && (
        <EstimateAnalyticsDrawer open={open} onOpenChange={setOpen} estimateId={status.estimateId} clientName={clientName ?? null} />
      )}
    </>
  )
}
