
import { T } from '@/components/i18n/t'
import { TranslatedTitle } from '@/components/i18n/translated-title'
import Link from 'next/link'
import type { ProjectWithClient } from '@/lib/queries/dashboard'
import { StatusBadge } from '@/components/dashboard/status-badge'
import { ProjectActions } from '@/components/dashboard/project-actions'
import { Card, CardContent } from '@/components/ui/card'
import { formatMoney } from '@/lib/money/currency'
import { formatDate } from '@/lib/utils/format-date'

interface ProjectCardProps {
  project: ProjectWithClient
}

export function ProjectCard({ project }: ProjectCardProps) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between mb-2">
          <div className="flex items-center gap-2">
            <Link
              href={`/projects/${project.id}`}
              className="font-medium hover:underline"
            >
              {project.name}
            </Link>
            {project.payment_status === 'paid' && (
              <TranslatedTitle
                source={project.paid_at ? 'Paid {date}' : 'Paid'}
                values={project.paid_at ? { date: formatDate(project.paid_at) } : undefined}
                className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800"
              >
                <T text={"Paid"} />
              </TranslatedTitle>
            )}
          </div>
          <ProjectActions projectId={project.id} projectName={project.name} />
        </div>
        <div className="space-y-1 text-sm text-muted-foreground mb-3">
          {project.client?.name && <p>{project.client.name}</p>}
          {project.project_type && <p>{project.project_type}</p>}
          <p>
            {formatDate(project.created_at, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            })}
          </p>
        </div>
        <div className="flex items-center justify-between">
          <StatusBadge status={project.status} estimate={project.estimate_status} />
          <span className="font-semibold">
            {formatMoney(project.total, project.currency_code, {
              minimumFractionDigits: 0,
              maximumFractionDigits: 0,
            })}
          </span>
        </div>
      </CardContent>
    </Card>
  )
}
