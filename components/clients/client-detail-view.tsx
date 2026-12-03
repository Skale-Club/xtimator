'use client'

import { useState } from 'react'
import type { ClientDetail } from '@/lib/queries/clients'
import { ClientBreadcrumb } from './client-breadcrumb'
import { ClientHeader } from './client-header'
import { ClientInfoGrid } from './client-info-grid'
import { ClientProjectsSection, type ClientProjectRow } from './client-projects-section'

/** Confirmed field patches update the whole page without replacing other edits. */
export function ClientDetailView({ client: original, projects, currencyCode }: {
  client: ClientDetail
  projects: ClientProjectRow[]
  currencyCode: string
}) {
  const [local, setLocal] = useState<{ source: ClientDetail; saved: Partial<ClientDetail> }>({ source: original, saved: {} })
  const isCurrent = local.source === original
  if (!isCurrent) {
    // A refreshed server record replaces the confirmed overlay without
    // remounting any inline editor or discarding its in-progress draft.
    setLocal({ source: original, saved: {} })
  }
  const client = isCurrent ? { ...original, ...local.saved } : original
  const onSaved = (patch: Partial<ClientDetail>) => {
    setLocal((previous) => ({ ...previous, saved: { ...previous.saved, ...patch } }))
  }
  const totalValue = projects.reduce((sum, project) => sum + (project.total ?? 0), 0)
  const activeCount = projects.filter((project) => project.status !== 'archived' && project.status !== 'declined').length

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <ClientBreadcrumb clientName={client.name} />
      <ClientHeader client={client} currencyCode={currencyCode} totalValue={totalValue} activeCount={activeCount} lastActivityAt={projects[0]?.created_at ?? null} onClientUpdated={onSaved} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <ClientProjectsSection clientId={client.id} projects={projects} currencyCode={currencyCode} />
        <div className="lg:sticky lg:top-4"><ClientInfoGrid client={client} onClientUpdated={onSaved} /></div>
      </div>
    </div>
  )
}
