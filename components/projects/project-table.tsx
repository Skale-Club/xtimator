'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { FolderOpen, Loader2, Pencil } from 'lucide-react'
import { DataTable, type ActiveFilter, type Column } from '@/components/ui/data-table'
import { ClientSheet } from '@/components/clients/client-sheet'
import { ClientPicker } from '@/components/clients/client-picker'
import { formatMoney } from '@/lib/money/currency'
import { formatDate } from '@/lib/utils/format-date'
import { useTranslation } from '@/lib/i18n/use-translation'
import { pausedHref } from '@/components/billing/paused-estimate-sheet'
import { linkProjectToClient } from '@/lib/actions/project'
import { moveProject } from '@/lib/actions/project-order'
import { computeMovedSortOrder } from '@/lib/projects/order'
import type { ClientDetail } from '@/lib/queries/clients'
import { useBackgroundGeneration } from '@/hooks/use-background-generations'
import { EstimateAnalyticsButton } from '@/components/projects/estimate-list-status'
import { ClientFilter } from '@/components/projects/client-filter'
import { ProjectFilterFields } from '@/components/projects/project-filter-fields'
import type { EstimateListStatus } from '@/lib/queries/estimate-list-status'
import { ProjectThumb } from '@/components/projects/project-thumb'
import {
  INTEREST_OPTIONS,
  NO_PROJECT_FILTERS,
  PERIOD_OPTIONS,
  STATUS_OPTIONS,
  matchesProjectFilters,
  readProjectFilters,
  writeProjectFilters,
  type ProjectListFilters,
} from '@/lib/projects/list-filters'

export interface ProjectTableRow {
  id: string
  name: string
  project_type?: string | null
  status: string
  total?: number | null
  currency_code?: unknown
  created_at: string
  client?: { id: string; name: string } | null
  payment_status?: 'unpaid' | 'paid' | 'refunded' | null
  paid_at?: string | null
  /** Client-side standing of the current estimate (lib/queries/estimate-list-status.ts). */
  estimate_status?: EstimateListStatus | null
  /** Stored thumbnail key (rendered through the storage proxy), null = initials. */
  cover_thumb_path?: string | null
  /** Custom list order (lower = higher); null/absent = not positioned yet. */
  sort_order?: number | null
}

/** Extra item the phone card asks the row menu to show (link or change the
 *  client), since the card itself only opens the project. */
export interface ProjectClientMenuAction {
  label: string
  onSelect: () => void
}

interface ProjectTableProps<TProject extends ProjectTableRow> {
  projects: TProject[]
  renderActions: (project: TProject, extra?: { clientAction?: ProjectClientMenuAction }) => ReactNode
  searchPlaceholder?: string
  /** Server-side view tabs the caller owns (Projects: Active / Archived). */
  viewTabs?: ReadonlyArray<{ value: string; label: string }>
  viewValue?: string
  onViewChange?: (value: string) => void
  /** Client picker of a caller that filters by client on the server; omitted, the list builds its own. */
  clientFilter?: ReactNode
  activeFilters?: ActiveFilter[]
  onClearFilters?: () => void
  emptyTitle?: string
  emptyDescription?: string
  emptyActionLabel?: string
  emptyActionHref?: string
  noResultsTitle?: string
  noResultsDescription?: string
  fallbackCurrencyCode?: unknown
  headerRight?: ReactNode
  title?: ReactNode
  pageSize?: number
  actionsHeader?: string
  companyId?: string
  editingClients?: ClientDetail[]
  /** Adds the "Custom order" sort and drag-and-drop reordering (the Projects page). */
  customOrder?: boolean
}

function ProjectClientCell({
  projectId,
  client,
  companyId,
  onEditClient,
  onCreateNew,
}: {
  projectId: string
  client: { id: string; name: string } | null | undefined
  companyId?: string
  onEditClient?: (clientId: string) => void
  onCreateNew?: () => void
}) {
  const { t } = useTranslation()
  return (
    // min-w-0 + the picker's truncate: a long client name ellipsizes in the
    // phone card's meta line instead of wrapping under the date.
    <div className="flex min-w-0 items-center">
      <ClientPicker
        projectId={projectId}
        currentClientId={client?.id ?? null}
        clientName={client?.name ?? null}
        variant="cell"
        align="start"
        onCreateNew={onCreateNew}
      />
      {client && companyId && onEditClient && (
        <button
          onClick={(e) => { e.stopPropagation(); onEditClient(client.id) }}
          // The glyph stays 12px; the padded box (with the negative margin) gives
          // a ~32px tap target without growing the row.
          className="-my-2 -mr-1 inline-flex shrink-0 items-center justify-center rounded-md p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={t('Edit client')}
          aria-label={t('Edit client')}
        >
          <Pencil className="h-3 w-3" />
        </button>
      )}
    </div>
  )
}

/**
 * 260927: "Generating estimate" pill for a project whose generation the
 * operator left running (lib/estimate/background-generations.ts). It clears on
 * its own when the app-shell watcher reads the outcome from the journal.
 */
function ProjectGeneratingBadge({ projectId }: { projectId: string }) {
  const generation = useBackgroundGeneration(projectId)
  const { t } = useTranslation()
  if (!generation) return null
  return (
    <span
      className="ml-2 inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
      data-testid="project-generating-badge"
    >
      <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
      {t('Generating estimate')}
    </span>
  )
}

function ProjectPaidBadge({ project }: { project: ProjectTableRow }) {
  const { t } = useTranslation()
  if (project.payment_status !== 'paid') return null

  return (
    <span
      title={project.paid_at ? `${t('Paid')} ${formatDate(project.paid_at)}` : t('Paid')}
      className="ml-2 inline-flex shrink-0 items-center rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800"
    >
      {t('Paid')}
    </span>
  )
}

export function ProjectTable<TProject extends ProjectTableRow>({
  projects,
  renderActions,
  searchPlaceholder,
  viewTabs,
  viewValue,
  onViewChange,
  clientFilter,
  activeFilters = [],
  onClearFilters,
  emptyTitle,
  emptyDescription,
  emptyActionLabel,
  emptyActionHref,
  noResultsTitle,
  noResultsDescription,
  fallbackCurrencyCode,
  headerRight,
  title,
  pageSize,
  actionsHeader,
  companyId,
  editingClients,
  customOrder,
}: ProjectTableProps<TProject>) {
  const { t } = useTranslation()
  // Optimistic positions of moved rows. An entry only applies while the row's
  // own sort_order is still the one it was moved from, so it drops by itself
  // once the revalidated list arrives.
  const [moved, setMoved] = useState<Record<string, { value: number; base: number | null }>>({})
  const [sheetOpen, setSheetOpen] = useState(false)
  const [editingClient, setEditingClient] = useState<ClientDetail | null>(null)
  const [createClientForProjectId, setCreateClientForProjectId] = useState<string | null>(null)
  // Analytics icon, Status and Client interest filters: only when the caller loaded estimate statuses.
  const hasEstimateStatus = projects.some((project) => project.estimate_status)
  const searchParams = useSearchParams()
  const [storedFilters, setStoredFilters] = useState<ProjectListFilters>(() => readProjectFilters(searchParams))
  const ownClients = useMemo(() => {
    const byId = new Map<string, { id: string; name: string }>()
    for (const project of projects) if (project.client) byId.set(project.client.id, project.client)
    return [...byId.values()].sort((x, y) => x.name.localeCompare(y.name))
  }, [projects])
  // A filter whose control is not on this list never narrows it.
  const listFilters: ProjectListFilters = {
    ...storedFilters,
    ...(hasEstimateStatus ? {} : { statuses: [], interest: [] }),
    ...(clientFilter ? { clientId: null } : {}),
  }

  function setListFilters(next: ProjectListFilters) {
    setStoredFilters(next)
    const url = new URL(window.location.href)
    writeProjectFilters(url.searchParams, next)
    if (url.href !== window.location.href) window.history.replaceState(null, '', url)
  }

  const amountLabel = (amount: number) =>
    formatMoney(amount, fallbackCurrencyCode ?? projects[0]?.currency_code, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    })
  const ownActiveFilters: ActiveFilter[] = [
    ...STATUS_OPTIONS.filter((o) => listFilters.statuses.includes(o.value)).map((o) => ({
      key: `status:${o.value}`,
      label: t(o.label),
      onRemove: () => setListFilters({ ...listFilters, statuses: listFilters.statuses.filter((v) => v !== o.value) }),
    })),
    ...INTEREST_OPTIONS.filter((o) => listFilters.interest.includes(o.value)).map((o) => ({
      key: `interest:${o.value}`,
      label: t(o.label),
      onRemove: () => setListFilters({ ...listFilters, interest: listFilters.interest.filter((v) => v !== o.value) }),
    })),
    ...(listFilters.clientId
      ? [{
          key: `client:${listFilters.clientId}`,
          label: ownClients.find((c) => c.id === listFilters.clientId)?.name ?? t('Unknown client'),
          onRemove: () => setListFilters({ ...listFilters, clientId: null }),
        }]
      : []),
    ...PERIOD_OPTIONS.filter((o) => o.value === listFilters.days).map((o) => ({
      key: `days:${o.value}`,
      label: t(o.label),
      onRemove: () => setListFilters({ ...listFilters, days: null }),
    })),
    ...(listFilters.min !== null
      ? [{
          key: `min:${listFilters.min}`,
          label: `≥ ${amountLabel(listFilters.min)}`,
          onRemove: () => setListFilters({ ...listFilters, min: null }),
        }]
      : []),
    ...(listFilters.max !== null
      ? [{
          key: `max:${listFilters.max}`,
          label: `≤ ${amountLabel(listFilters.max)}`,
          onRemove: () => setListFilters({ ...listFilters, max: null }),
        }]
      : []),
  ]

  function orderOf(project: ProjectTableRow | undefined): number | null {
    if (!project) return null
    const base = project.sort_order ?? null
    const entry = moved[project.id]
    return entry && entry.base === base ? entry.value : base
  }

  function handleMove(movedKey: string, aboveKey: string | null, belowKey: string | null) {
    const byId = new Map(projects.map((project) => [project.id, project]))
    const project = byId.get(movedKey)
    if (!project) return
    const base = project.sort_order ?? null
    const previous = moved[movedKey]

    const optimistic = computeMovedSortOrder(
      aboveKey === null ? undefined : orderOf(byId.get(aboveKey)),
      belowKey === null ? undefined : orderOf(byId.get(belowKey)),
    )
    if (optimistic !== null) setMoved((current) => ({ ...current, [movedKey]: { value: optimistic, base } }))

    const revert = () => {
      setMoved((current) => {
        const next = { ...current }
        if (previous) next[movedKey] = previous
        else delete next[movedKey]
        return next
      })
      toast.error(localizedNotice(t, 'Could not move the project.'))
    }

    moveProject(movedKey, { aboveId: aboveKey, belowId: belowKey })
      .then((result) => {
        if ('error' in result || !result.data) {
          revert()
          return
        }
        const serverValue = result.data.sort_order
        setMoved((current) => ({ ...current, [movedKey]: { value: serverValue, base } }))
      })
      .catch(revert)
  }

  function handleEditClient(clientId: string) {
    const client = editingClients?.find((entry) => entry.id === clientId)
    if (!client) {
      toast.error(localizedNotice(t, 'Client not found. Please reload the page.'))
      return
    }
    setEditingClient(client)
    setSheetOpen(true)
  }

  function handleSheetChange(open: boolean) {
    setSheetOpen(open)
    if (!open) {
      setEditingClient(null)
    }
  }

  const columns: Column<TProject>[] = [
    {
      key: 'name',
      header: t('Name'),
      className: 'pl-4',
      sortDesc: 'z-a',
      sortAsc: 'alphabetical',
      cell: (project) => (
        <div className="relative -m-3 -ml-4 flex items-center p-3 pl-4">
          <Link
            href={`/projects/${project.id}`}
            className="absolute inset-0"
            aria-hidden="true"
            tabIndex={-1}
          />
          <ProjectThumb name={project.name} thumbPath={project.cover_thumb_path} size={40} className="mr-3" />
          <span className="font-medium hover:underline">{project.name}</span>
          {project.status === 'awaiting_credits' && <PausedForCreditsBadge project={project} />}
          <ProjectGeneratingBadge projectId={project.id} />
          <ProjectPaidBadge project={project} />
        </div>
      ),
    },
    {
      key: 'client',
      header: t('Client'),
      cell: (project) => (
        <ProjectClientCell
          projectId={project.id}
          client={project.client}
          companyId={companyId}
          onEditClient={companyId ? handleEditClient : undefined}
          onCreateNew={companyId ? () => setCreateClientForProjectId(project.id) : undefined}
        />
      ),
    },
    {
      key: 'total',
      header: t('Total'),
      sortDesc: 'highest',
      sortAsc: 'lowest',
      cell: (project) =>
        formatMoney(project.total, project.currency_code ?? fallbackCurrencyCode, {
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        }),
    },
    {
      key: 'date',
      header: t('Date'),
      sortDesc: 'newest',
      sortAsc: 'oldest',
      cell: (project) =>
        formatDate(project.created_at, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }),
    },
    {
      key: 'actions',
      header: actionsHeader ?? t('Actions'),
      // The analytics icon sits beside the row menu (it replaced the Status column).
      className: hasEstimateStatus ? 'w-[120px]' : 'w-[50px]',
      cell: (project) =>
        hasEstimateStatus ? (
          <div className="flex items-center justify-end gap-1.5">
            <EstimateAnalyticsButton status={project.estimate_status} clientName={project.client?.name ?? null} />
            {renderActions(project)}
          </div>
        ) : (
          renderActions(project)
        ),
    },
  ]

  return (
    <>
      <DataTable<TProject>
        data={projects}
        columns={columns}
        getRowKey={(project) => project.id}
        searchPlaceholder={searchPlaceholder ?? t('Search projects...')}
        searchFn={(project, term) =>
          project.name.toLowerCase().includes(term) ||
          (project.client?.name?.toLowerCase().includes(term) ?? false) ||
          (project.project_type?.toLowerCase().includes(term) ?? false)
        }
        sortOptions={[
          {
            value: 'newest',
            label: t('Newest'),
            sort: (a, b) =>
              new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
          },
          {
            value: 'oldest',
            label: t('Oldest'),
            sort: (a, b) =>
              new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
          },
          {
            value: 'highest',
            label: t('Highest Value'),
            sort: (a, b) => (b.total ?? 0) - (a.total ?? 0),
          },
          {
            value: 'lowest',
            label: t('Lowest Value'),
            sort: (a, b) => (a.total ?? 0) - (b.total ?? 0),
          },
          ...(hasEstimateStatus
            ? [
                {
                  value: 'activity',
                  label: t('Last client activity'),
                  // Newest client open or answer first; never-opened estimates last.
                  sort: (a: TProject, b: TProject) =>
                    (b.estimate_status?.lastActivityAt ? new Date(b.estimate_status.lastActivityAt).getTime() : -Infinity) -
                    (a.estimate_status?.lastActivityAt ? new Date(a.estimate_status.lastActivityAt).getTime() : -Infinity) || 0,
                },
              ]
            : []),
          {
            value: 'alphabetical',
            label: t('Alphabetical'),
            sort: (a, b) => a.name.localeCompare(b.name),
          },
          {
            value: 'z-a',
            label: t('Z → A'),
            sort: (a, b) => b.name.localeCompare(a.name),
          },
          ...(customOrder
            ? [
                {
                  value: 'custom',
                  label: t('Custom order'),
                  // The owner's own order: lowest sort_order first, unpositioned last, then newest.
                  sort: (a: TProject, b: TProject) => {
                    const ao = orderOf(a)
                    const bo = orderOf(b)
                    if (ao !== null && bo !== null && ao !== bo) return ao - bo
                    if (ao === null && bo !== null) return 1
                    if (ao !== null && bo === null) return -1
                    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
                  },
                },
              ]
            : []),
        ]}
        defaultSort="newest"
        reorder={customOrder
          ? { sortValue: 'custom', onMove: handleMove, disabledHint: t('Clear the search and filters to reorder.') }
          : undefined}
        rememberSortKey={customOrder ? 'projects:list:sort' : undefined}
        filterPanel
        filterTabs={viewTabs?.map((tab) => ({ key: tab.value, label: t(tab.label) }))}
        filterValue={viewTabs ? viewValue : undefined}
        onFilterChange={viewTabs ? onViewChange : undefined}
        filterTabsLabel={t('View')}
        rowFilter={ownActiveFilters.length > 0 ? (project) => matchesProjectFilters(project, listFilters) : undefined}
        filters={() => (
          <ProjectFilterFields
            value={listFilters}
            onChange={setListFilters}
            showEstimateFilters={hasEstimateStatus}
            clientFilter={clientFilter ?? (ownClients.length > 0 && (
              <ClientFilter
                clients={ownClients}
                clientId={listFilters.clientId}
                onChange={(clientId) => setListFilters({ ...listFilters, clientId })}
              />
            ))}
          />
        )}
        activeFilters={[...activeFilters, ...ownActiveFilters]}
        onClearFilters={() => {
          setListFilters(NO_PROJECT_FILTERS)
          onClearFilters?.()
        }}
        emptyTitle={emptyTitle ?? 'No projects yet'}
        emptyDescription={emptyDescription ?? 'Create your first project to get started'}
        emptyActionLabel={emptyActionLabel}
        emptyActionHref={emptyActionHref}
        noResultsTitle={noResultsTitle ?? 'No projects match your search'}
        noFilterResultsTitle="No projects match your filters"
        noResultsDescription={noResultsDescription ?? ''}
        emptyIcon={FolderOpen}
        headerRight={headerRight}
        title={title}
        pageSize={pageSize}
        renderMobileCard={(project) => (
          <ProjectTableCard
            key={project.id}
            project={project}
            renderActions={renderActions}
            fallbackCurrencyCode={fallbackCurrencyCode}
            showAnalytics={hasEstimateStatus}
            onCreateNew={companyId ? () => setCreateClientForProjectId(project.id) : undefined}
          />
        )}
      />
      {companyId && (
        <ClientSheet
          open={sheetOpen}
          onOpenChange={handleSheetChange}
          client={editingClient}
          companyId={companyId}
        />
      )}
      {companyId && createClientForProjectId && (
        <ClientSheet
          open
          onOpenChange={(open) => { if (!open) setCreateClientForProjectId(null) }}
          client={null}
          companyId={companyId}
          onCreated={async (clientId) => {
            const result = await linkProjectToClient(createClientForProjectId, clientId)
            if (result.error) throw new Error(result.error)
          }}
        />
      )}
    </>
  )
}

function ProjectTableCard<TProject extends ProjectTableRow>({
  project,
  renderActions,
  fallbackCurrencyCode,
  showAnalytics,
  onCreateNew,
}: {
  project: TProject
  renderActions: ProjectTableProps<TProject>['renderActions']
  fallbackCurrencyCode?: unknown
  /** The list has estimate statuses: keep the analytics slot so the menus line up. */
  showAnalytics: boolean
  onCreateNew?: () => void
}) {
  const { t } = useTranslation()
  const [pickerOpen, setPickerOpen] = useState(false)
  // The whole card opens the project. Linking or changing the client lives in
  // the row menu: a tappable client link in the meta line used to swallow taps
  // meant for the card (its padded hit area reached into the title line).
  const clientAction: ProjectClientMenuAction = {
    label: project.client ? t('Change client') : t('Add client'),
    // After the menu has closed and handed focus back, or the picker would
    // read that focus move as an outside interaction and close at once.
    onSelect: () => window.setTimeout(() => setPickerOpen(true), 60),
  }
  return (
    // Two lines (thumbnail + title, then value, date and client) and, behind a
    // light divider, a column with analytics above the row menu.
    <div data-testid="project-card" className="relative flex items-stretch gap-3 border-b border-border/50 py-2 last:border-0">
      <Link href={`/projects/${project.id}`} className="absolute inset-0" aria-hidden tabIndex={-1} />
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProjectThumb name={project.name} thumbPath={project.cover_thumb_path} size={40} />
          <span className="line-clamp-2 min-w-0 text-base font-medium leading-snug [overflow-wrap:anywhere]">{project.name}</span>
        </div>
        {/* nowrap: only the client name gives way on a narrow phone */}
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
          <span className="shrink-0 text-sm font-semibold text-foreground">
            {formatMoney(project.total, project.currency_code ?? fallbackCurrencyCode, {
              minimumFractionDigits: 0,
              maximumFractionDigits: 0,
            })}
          </span>
          <span className="shrink-0 text-muted-foreground/40" aria-hidden>·</span>
          <span className="shrink-0">
            {formatDate(project.created_at, { month: 'short', day: 'numeric', year: 'numeric' })}
          </span>
          {project.client && (
            <>
              <span className="shrink-0 text-muted-foreground/40" aria-hidden>·</span>
              <span className="min-w-0 truncate">{project.client.name}</span>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 empty:hidden [&>*]:ml-0">
          {project.status === 'awaiting_credits' && <PausedForCreditsBadge project={project} />}
          <ProjectGeneratingBadge projectId={project.id} />
          <ProjectPaidBadge project={project} />
        </div>
      </div>
      <div className="relative z-10 flex shrink-0 flex-col items-center justify-center border-l border-border/50 pl-2">
        {showAnalytics && (
          <EstimateAnalyticsButton
            status={project.estimate_status}
            clientName={project.client?.name ?? null}
            className="h-10 w-12 justify-center px-0"
          />
        )}
        {renderActions(project, { clientAction })}
      </div>
      <ClientPicker
        projectId={project.id}
        currentClientId={project.client?.id ?? null}
        variant="anchor"
        align="start"
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onCreateNew={onCreateNew}
      />
    </div>
  )
}

/** Credits plan 2026-11-20: the project's capture waits for a top-up; opens the paused sheet. */
function PausedForCreditsBadge({ project }: { project: { id: string; paused_attempt_id?: string } }) {
  const { t } = useTranslation()
  const href = project.paused_attempt_id
    ? pausedHref(project.id, project.paused_attempt_id)
    : `/projects/${project.id}`
  return (
    <Link
      href={href}
      data-testid="paused-for-credits-badge"
      onClick={(e) => e.stopPropagation()}
      className="relative z-10 ml-2 inline-flex shrink-0 items-center rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-500 hover:bg-amber-500/15"
    >
      {t('Paused: out of credits')}
    </Link>
  )
}
