'use client'

import { useMemo, type ReactNode } from 'react'
import Link from 'next/link'
import { AlertCircle, ChevronLeft, History } from 'lucide-react'
import { ProjectTitle } from '@/components/workspace/project-title'
import type { ProjectDetail } from '@/lib/queries/project'
import { useEstimateVersionSlot, type VersionSlot } from '@/components/workspace/estimate-version-context'
import { useBreadcrumb } from '@/components/app-shell/breadcrumb-context'
import { formatCurrency } from '@/lib/utils/format'
import { useAppTranslation, useTranslation } from '@/lib/i18n/use-translation'
import { cn } from '@/lib/utils'
import { PausedChip } from '@/components/billing/paused-chip'
import { EstimateStatusChip } from './estimate-status'
import { useGenerationStatus, type GenerationStatus } from '@/components/workspace/generation-status-context'
import { GenerationChip, GenerationProgressLine, useGenerationSnapshot } from '@/components/capture/generation-progress-banner'

/** Same horizontal padding as the workspace content column below the bar. */
const GUTTER = 'px-3 sm:px-5 md:px-6'

/** Only while saving or when a save failed; idle/saved/dirty render nothing. */
function SaveState({ slot }: { slot: VersionSlot }) {
  const { t } = useTranslation()
  if (slot.isReadOnly) return null

  let body: ReactNode = null
  if (slot.saveStatus === 'saving') {
    body = <span className="text-muted-foreground">{t('Saving…')}</span>
  } else if (slot.saveStatus === 'error') {
    body = (
      <>
        <span className="inline-flex items-center gap-1 text-[hsl(var(--destructive-text))]">
          <AlertCircle className="size-[15px]" aria-hidden />
          {t('Not saved')}
        </span>
        {slot.onRetrySave && (
          <button
            type="button"
            onClick={slot.onRetrySave}
            className="relative h-7 rounded-full bg-[hsl(var(--destructive-text)/0.12)] px-2.5 font-semibold text-[hsl(var(--destructive-text))] after:absolute after:-inset-1.5 after:content-['']"
          >
            {t('Try again')}
          </button>
        )}
      </>
    )
  }
  if (!body) return null

  return (
    <span aria-live="polite" className="inline-flex items-center gap-2 whitespace-nowrap text-[12.5px] font-medium">
      {body}
    </span>
  )
}

function StatusChip({ slot }: { slot: VersionSlot }) {
  return (
    <EstimateStatusChip
      viewCount={slot.viewCount}
      lastViewedAt={slot.lastViewedAt}
      changeOrderCount={slot.changeOrderCount}
      clientResponse={slot.clientResponse}
      respondedAt={slot.respondedAt}
      onClick={slot.onOpenStatus}
      locked={!!slot.isLocked}
    />
  )
}

/** Another tab or session made a newer version: this one can't be saved. */
function SupersededChip() {
  const { t } = useTranslation()
  return (
    <span
      data-testid="editor-superseded-chip"
      title={t('A newer version of this estimate was created elsewhere. Create a new version to keep editing.')}
      className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full bg-muted px-2.5 text-[12.5px] font-medium text-muted-foreground"
    >
      <History aria-hidden className="size-3.5 shrink-0" />
      {t('Old version')}
    </span>
  )
}

function GenerationIndicator({ status }: { status: GenerationStatus }) {
  const snapshot = useGenerationSnapshot(status)
  return <GenerationChip snapshot={snapshot} />
}

function GenerationLine({ status }: { status: GenerationStatus }) {
  const snapshot = useGenerationSnapshot(status)
  return <GenerationProgressLine fraction={snapshot.fraction} />
}

/**
 * Editor frame v2 top bar: back, project name, client, live total, status and
 * save state. Drop-in replacement for ProjectHeader. `slot` is null while no
 * estimate is on screen (loading skeleton, client tab): then only back + name
 * + client render.
 */
export function EditorTopBar({ project, canRename }: { project: ProjectDetail; canRename?: boolean }) {
  const { slot } = useEstimateVersionSlot()
  const { t } = useTranslation()
  // The breadcrumb is app chrome: app language, never the estimate's (QA 2026-11-20).
  const { t: tApp } = useAppTranslation()
  const projectsLabel = tApp('Projects')
  const breadcrumbItems = useMemo(
    () => [
      { label: projectsLabel, href: '/projects' },
      { label: project.name },
    ],
    [project.name, projectsLabel],
  )

  // Feeds the global breadcrumb for the desktop top bar (same as ProjectHeader).
  useBreadcrumb(breadcrumbItems)

  const subtitle = [project.client?.name, slot?.estimateNumber].filter(Boolean).join(' · ')
  // Credits plan 2026-11-20: the capture is paused for credits (set by the page).
  const pausedChip = project.paused_attempt_id ? (
    <PausedChip projectId={project.id} attemptId={project.paused_attempt_id} />
  ) : null
  const hasTotal = typeof slot?.total === 'number'

  const generation = useGenerationStatus()
  const accepted = slot?.clientResponse === 'accepted'
  const saveFeedback = slot && !slot.isReadOnly && (slot.saveStatus === 'saving' || slot.saveStatus === 'error')
  const hasChips = accepted || pausedChip || generation || saveFeedback || slot?.superseded

  return (
    <header
      data-testid="editor-top-bar"
      className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-sm [-webkit-backdrop-filter:blur(4px)] pt-[env(safe-area-inset-top,0px)] md:pt-0"
    >
      <div className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 md:grid-cols-[minmax(0,1fr)_auto_auto] md:gap-x-5',
        accepted && 'py-1.5 md:py-2',
        GUTTER,
      )}>
        <div className={cn(
          'col-start-1 row-start-1 flex min-w-0 items-center gap-2',
          accepted && 'col-span-full md:col-span-1',
        )}>
          <Link
            href="/projects"
            prefetch={false}
            aria-label={tApp('Back to projects')}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring md:hidden"
          >
            <ChevronLeft size={20} aria-hidden />
          </Link>
          <div className="min-w-0 flex-1">
            <ProjectTitle
              size="compact"
              projectId={project.id}
              initialName={project.name}
              onRenameSuccess={slot?.onProjectRenamed}
              canRename={canRename}
            />
            {subtitle && <p className="truncate text-[12.5px] leading-4 text-muted-foreground">{subtitle}</p>}
          </div>
        </div>

        {hasChips && (
          <div
            data-testid="editor-top-bar-status"
            className={cn(
              'col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-2 md:row-start-1',
              accepted ? 'md:col-start-2' : 'col-span-full md:col-span-1 md:col-start-2',
            )}
          >
            {accepted && slot && <StatusChip slot={slot} />}
            {pausedChip}
            {generation && <GenerationIndicator status={generation} />}
            {saveFeedback && <SaveState slot={slot} />}
            {slot?.superseded && <SupersededChip />}
          </div>
        )}
        {hasTotal && slot && (
          <div className={cn(
            'col-start-2 row-start-1 text-right md:col-start-3',
            accepted && 'row-start-2 md:row-start-1',
          )}>
            <div data-testid="editor-top-bar-total" className="text-[17px] font-bold leading-tight tracking-tight tabular-nums md:text-xl md:leading-tight">
              {formatCurrency(slot.total as number, slot.currencyCode)}
            </div>
            <div className="text-[10.5px] font-medium uppercase leading-3 tracking-[0.06em] text-muted-foreground">
              {t('Total')}
            </div>
          </div>
        )}
      </div>

      {generation && <GenerationLine status={generation} />}
    </header>
  )
}
