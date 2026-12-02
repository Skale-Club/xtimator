'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslation } from '@/lib/i18n/use-translation'
import { cn } from '@/lib/utils'
import { ListPage } from '@/components/ui/list-page'
import { ClientFilter } from '@/components/projects/client-filter'
import { ProjectRowActions } from '@/components/projects/project-row-actions'
import { ProjectTable } from '@/components/projects/project-table'
import type { ProjectListRow, ProjectListStatus } from '@/lib/queries/project'
import type { ClientDetail } from '@/lib/queries/clients'

// Server-side views (?status=): they pick which projects load. In the Filters
// panel, Archived counts as a filter and "Clear filters" goes back to Active.
const VIEW_TABS: ReadonlyArray<{ value: ProjectListStatus; label: string }> = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
]

interface Props {
  status: ProjectListStatus
  clientId: string | null
  currencyCode: string
  companyId: string
  projects: ProjectListRow[]
  clients: ClientDetail[]
}

export function ProjectsPageShell({
  status,
  clientId,
  currencyCode,
  companyId,
  projects,
  clients,
}: Props) {
  const router = useRouter()
  const { t } = useTranslation()
  const [isPending, startTransition] = useTransition()

  function pushQuery(next: { status?: ProjectListStatus; client?: string | null }) {
    // Start from the live URL so the list's own params (q, sort) survive a
    // view or client change; the page goes back to 1 because the rows change.
    const params = new URLSearchParams(window.location.search)
    const s = next.status ?? status
    const c = next.client === undefined ? clientId : next.client
    if (s !== 'active') params.set('status', s)
    else params.delete('status')
    if (c) params.set('client', c)
    else params.delete('client')
    params.delete('page')
    const qs = params.toString()
    startTransition(() => router.push(qs ? `/projects?${qs}` : '/projects'))
  }

  const selectedClient = clientId ? clients.find((c) => c.id === clientId) : null
  // A client id that no longer exists (deleted client, old link) still filters
  // the server query, so it must still show as a removable filter.
  const clientChipLabel = clientId ? selectedClient?.name ?? t('Unknown client') : null

  return (
    <ListPage>
      <div aria-busy={isPending} className={cn('transition-opacity', isPending && 'opacity-60')}>
        <ProjectTable<ProjectListRow>
          viewTabs={VIEW_TABS}
          viewValue={status}
          onViewChange={(value) => pushQuery({ status: value as ProjectListStatus })}
          clientFilter={<ClientFilter clients={clients} clientId={clientId} onChange={(id) => pushQuery({ client: id })} />}
          activeFilters={clientChipLabel ? [{ key: 'client', label: clientChipLabel, onRemove: () => pushQuery({ client: null }) }] : []}
          onClearFilters={() => { if (clientId || status !== 'active') pushQuery({ status: 'active', client: null }) }}
          pageSize={20}
          customOrder
          projects={projects}
          fallbackCurrencyCode={currencyCode}
          companyId={companyId}
          editingClients={clients}
          emptyTitle={
            clientId
              ? 'No projects for this client here'
              : status === 'active'
                ? 'No projects yet'
                : 'No archived projects'
          }
          emptyDescription={
            clientId
              ? 'Pick another client or clear the filter.'
              : status === 'active'
                ? 'Create your first project to get started.'
                : 'Archived projects appear here.'
          }
          emptyActionLabel={status === 'active' && !clientId ? 'Create project' : undefined}
          emptyActionHref={status === 'active' && !clientId ? '?modal=new-project' : undefined}
          renderActions={(project, extra) => (
            <ProjectRowActions
              projectId={project.id}
              projectName={project.name}
              status={status}
              clientAction={extra?.clientAction}
            />
          )}
        />
      </div>
    </ListPage>
  )
}
