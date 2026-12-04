'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import {
  CheckCircle2,
  Download,
  Eye,
  Flame,
  Inbox,
  PenLine,
  Printer,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import { useTranslation } from '@/lib/i18n/use-translation'
import { useRelativeLabel } from '@/components/projects/estimate-list-status'
import { projectEstimateHref } from '@/lib/projects/estimate-href'
import { cn } from '@/lib/utils'
import type { ClientActivityKind, ClientActivityRow } from '@/lib/queries/client-activity'

const SENTENCE: Record<ClientActivityKind, string> = {
  opened: '{who} opened {project}',
  pdf_download: '{who} downloaded the PDF of {project}',
  sign_start: '{who} started signing {project}',
  print: '{who} printed {project}',
  accepted: '{who} accepted {project}',
  declined: '{who} declined {project}',
}

/** Folded repeat opens ("opened 4 times"); {n} is filled after translation. */
const OPENED_MANY = '{who} opened {project} {n} times'

const ICON: Record<ClientActivityKind, { Icon: LucideIcon; tone: string }> = {
  opened: { Icon: Eye, tone: 'bg-primary/10 text-primary' },
  pdf_download: { Icon: Download, tone: 'bg-primary/10 text-primary' },
  sign_start: { Icon: PenLine, tone: 'bg-amber-500/15 text-amber-500' },
  print: { Icon: Printer, tone: 'bg-primary/10 text-primary' },
  accepted: { Icon: CheckCircle2, tone: 'bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))]' },
  declined: { Icon: XCircle, tone: 'bg-[hsl(var(--destructive-text)/0.12)] text-[hsl(var(--destructive-text))]' },
}

export function clientActivityHref(projectId: string, estimateId: string): string {
  return `${projectEstimateHref(projectId, estimateId)}&analytics=1`
}

/** Renders the translated sentence with the client and project names in bold. */
function Sentence({ template, who, project, n }: { template: string; who: string; project: string; n?: number }) {
  const parts = template.replace('{n}', String(n ?? '')).split(/(\{who\}|\{project\})/g)
  return (
    <>
      {parts.map((part, i): ReactNode => {
        if (part === '{who}') return <strong key={i} className="font-semibold">{who}</strong>
        if (part === '{project}') return <strong key={i} className="font-semibold">{project}</strong>
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

function ActivityRow({ row }: { row: ClientActivityRow }) {
  const { t } = useTranslation()
  const relative = useRelativeLabel()
  const { Icon, tone } = ICON[row.kind]
  const device = row.device === 'mobile' ? t('phone') : row.device === 'desktop' ? t('computer') : ''
  return (
    <li>
      <Link
        href={clientActivityHref(row.projectId, row.estimateId)}
        data-testid="client-activity-row"
        className="flex min-w-0 items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', tone)}>
          <Icon className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm leading-snug [overflow-wrap:anywhere]">
            <Sentence
              template={row.kind === 'opened' && row.count > 1 ? t(OPENED_MANY) : t(SENTENCE[row.kind])}
              who={row.clientName ?? t('A client')}
              project={row.projectName}
              n={row.count}
            />
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground" suppressHydrationWarning>
            {[relative(row.at), device].filter(Boolean).join(' · ')}
          </span>
        </span>
        {row.hot && (
          <span
            title={t('Hot')}
            data-testid="client-activity-hot"
            className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full bg-orange-500/15 px-2 text-xs font-semibold text-orange-500"
          >
            <Flame className="size-3.5" aria-hidden />
            {t('Hot')}
          </span>
        )}
      </Link>
    </li>
  )
}

/** What clients did with the estimates lately: the "Client activity" tab of Notifications. */
export function ClientActivityList({ rows }: { rows: ClientActivityRow[] }) {
  const { t } = useTranslation()
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-6 py-16 text-center">
        <Inbox className="size-6 text-muted-foreground" aria-hidden />
        <p className="max-w-[260px] text-sm text-muted-foreground">
          {t("When a client opens an estimate, you'll see it here.")}
        </p>
      </div>
    )
  }
  return (
    <ul className="-mx-2 flex flex-col" data-testid="client-activity-list">
      {rows.map((row) => (
        <ActivityRow key={row.id} row={row} />
      ))}
    </ul>
  )
}
