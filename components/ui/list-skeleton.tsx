import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/**
 * Loading placeholders built from the same measurements as the real list
 * (list-toolbar.tsx + data-table.tsx): 36px controls, search + Filters, table
 * rows from md, cards below. Shared by the list screens so a skeleton can't
 * drift from what it stands for.
 */

const control = 'h-9 rounded-lg'

/** Toolbar of a panel list (projects): search + Filters on every width. */
export function ListPanelToolbarSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Skeleton className={cn(control, 'min-w-0 flex-1 lg:max-w-80')} />
      <Skeleton className={cn(control, 'w-24')} />
    </div>
  )
}

/** Phone rows of the project lists: thumbnail + title, meta line, then analytics above the menu. */
export function ProjectCardsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="md:hidden">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-stretch gap-3 border-b border-border/50 py-2 last:border-0">
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
            <div className="flex items-center gap-2.5">
              <Skeleton className="size-10 shrink-0 rounded-md" />
              <Skeleton className="h-5" style={{ width: `${50 + ((r * 17) % 30)}%` }} />
            </div>
            <Skeleton className="h-4 w-3/4" />
          </div>
          <div className="flex h-20 w-14 shrink-0 flex-col items-center justify-around border-l border-border/50 pl-2">
            <Skeleton className="h-4 w-8" />
            <Skeleton className="h-4 w-6" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Table rows (md+) and card rows (phone). `leading` draws an avatar/thumbnail. */
export function ListRowsSkeleton({ rows = 6, columns = 4, leading = false, projectCards = false }: { rows?: number; columns?: number; leading?: boolean; projectCards?: boolean }) {
  return (
    <>
      <div className="hidden md:block">
        <div className="flex items-center gap-6 border-b border-border px-2 py-3">
          {Array.from({ length: columns }).map((_, c) => (
            <Skeleton key={c} className={cn('h-3', c === 0 ? 'w-24 flex-[2]' : 'w-16 flex-1')} />
          ))}
          <Skeleton className="h-3 w-10" />
        </div>
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r} className="flex h-[57px] items-center gap-6 border-b border-border/60 px-2 last:border-0">
            <div className="flex flex-[2] items-center gap-3">
              {leading && <Skeleton className="size-8 shrink-0 rounded-full" />}
              <Skeleton className="h-4" style={{ width: `${55 + ((r * 17) % 35)}%` }} />
            </div>
            {Array.from({ length: columns - 1 }).map((_, c) => (
              <div key={c} className="flex-1"><Skeleton className="h-4" style={{ width: `${45 + ((r + c) * 13) % 40}%` }} /></div>
            ))}
            <Skeleton className="size-6 rounded-md" />
          </div>
        ))}
      </div>
      {projectCards ? <ProjectCardsSkeleton /> : <div className="md:hidden">
        {Array.from({ length: Math.min(rows, 5) }).map((_, r) => (
          <div key={r} className="flex items-center gap-3 border-b border-border/50 py-3 last:border-0">
            {leading && <Skeleton className="size-9 shrink-0 rounded-full" />}
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-4" style={{ width: `${55 + ((r * 17) % 35)}%` }} />
              <Skeleton className="h-3 w-1/3" />
            </div>
            <Skeleton className="h-4 w-14 shrink-0" />
            <Skeleton className="size-6 shrink-0 rounded-md" />
          </div>
        ))}
      </div>}
    </>
  )
}
