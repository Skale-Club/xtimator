'use client'

import { BarChart3, Lock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/i18n/use-translation'
import { relativeAgo } from '@/components/workspace/estimate/analytics/format'

/**
 * Where the estimate stands, told only by what the client did. There is no
 * draft / shared state: the link works from the first minute and content only
 * locks when the client answers (owner decision 2026-11-21).
 */
export type EstimateStatus = 'unopened' | 'viewed' | 'accepted' | 'declined'

interface StatusInput {
  /** Kept for callers; no longer changes the status (send events live in the analytics timeline). */
  sentAt?: string | null
  viewCount?: number
  clientResponse?: string | null
}

export function deriveEstimateStatus(i: StatusInput): EstimateStatus {
  if (i.clientResponse === 'accepted') return 'accepted'
  if (i.clientResponse === 'declined') return 'declined'
  if ((i.viewCount ?? 0) > 0) return 'viewed'
  return 'unopened'
}

function shortDate(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

const TONE: Record<EstimateStatus, { pill: string; dot: string }> = {
  unopened: { pill: 'bg-muted text-muted-foreground', dot: 'bg-muted-foreground/60' },
  viewed: { pill: 'bg-primary/10 text-primary', dot: 'bg-primary' },
  accepted: { pill: 'bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))]', dot: 'bg-[hsl(var(--success))]' },
  declined: { pill: 'bg-[hsl(var(--destructive-text)/0.12)] text-[hsl(var(--destructive-text))]', dot: 'bg-[hsl(var(--destructive-text))]' },
}

interface EstimateStatusChipProps extends StatusInput {
  respondedAt?: string | null
  /** Last time the client opened the link: an opened estimate says how long ago. */
  lastViewedAt?: string | null
  /** Accepted estimate: change orders sent to the client, appended to the label. */
  changeOrderCount?: number
  onClick?: () => void
  /** Content lock (accepted, or signed and waiting): a lock replaces the dot.
   *  A declined estimate keeps its dot: it can be reopened. */
  locked?: boolean
}

export function EstimateStatusChip({
  viewCount = 0,
  clientResponse,
  respondedAt,
  lastViewedAt,
  changeOrderCount = 0,
  onClick,
  locked = false,
}: EstimateStatusChipProps) {
  const { t } = useTranslation()
  const status = deriveEstimateStatus({ viewCount, clientResponse })
  const date = shortDate(respondedAt)
  const showLock = locked && status !== 'declined'

  let label: string
  if (status === 'accepted') {
    label = date ? `${t('Accepted')} · ${date}` : t('Accepted')
    if (changeOrderCount > 0) {
      const count = t(changeOrderCount === 1 ? '{n} change order' : '{n} change orders').replace('{n}', String(changeOrderCount))
      label = `${label} · ${count}`
    }
  }
  else if (status === 'declined') label = date ? `${t('Declined')} · ${date}` : t('Declined')
  else if (status === 'viewed') {
    const ago = lastViewedAt ? relativeAgo(lastViewedAt, t) : ''
    label = ago ? `${t('Viewed')} ${viewCount}× · ${ago}` : `${t('Viewed')} ${viewCount}×`
  }
  else label = locked ? t('Locked') : t('Not opened yet')

  const tone = TONE[status]
  const className = cn(
    'relative inline-flex max-w-full items-center gap-2 rounded-full px-3.5 py-1.5 text-left text-[13px] font-medium md:gap-1.5 md:px-2.5 md:py-1 md:text-[12.5px]',
    tone.pill,
  )
  const content = (
    <>
      {showLock ? (
        <Lock aria-hidden className="size-3 shrink-0" data-testid="estimate-status-lock" />
      ) : (
        <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', tone.dot)} />
      )}
      <span className="min-w-0 leading-tight">{label}</span>
      {/* Clickable chip: the chart icon says it opens the status and analytics panel. */}
      {onClick && <BarChart3 aria-hidden className="size-3.5 shrink-0 opacity-80" data-testid="estimate-status-analytics-icon" />}
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={`${t('Estimate status')}: ${label}`}
        className={cn(className, "min-h-11 focus-visible:outline-2 focus-visible:outline-ring md:min-h-7 md:after:absolute md:after:-inset-y-2 md:after:inset-x-0 md:after:content-['']")}
      >
        {content}
      </button>
    )
  }
  return <span className={className}>{content}</span>
}
