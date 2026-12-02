import { Skeleton } from '@/components/ui/skeleton'
import { ListCard } from '@/components/ui/list-page'
import { ListPanelToolbarSkeleton, ListRowsSkeleton } from '@/components/ui/list-skeleton'

/**
 * Dashboard placeholders, shared by app/(app)/dashboard/loading.tsx (whole
 * page) and the page's Suspense fallbacks (each section while it streams), so
 * both show exactly the layout that replaces them.
 */

/** Mirrors StatCards / StatCard: 2 columns (4 from lg), icon + label row, number below. */
export function StatCardsSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 px-4 sm:gap-4 sm:px-6 lg:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-1.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 sm:gap-2.5 sm:p-5">
          <div className="flex min-h-6 items-center gap-2 sm:min-h-8 sm:gap-2.5">
            <Skeleton className="size-6 shrink-0 rounded-lg sm:size-8" />
            <Skeleton className="h-3 w-20 max-w-full" />
          </div>
          <Skeleton className="ml-auto h-6 w-16 sm:h-7" />
        </div>
      ))}
    </div>
  )
}

/** Mirrors ProjectList in its card: title, search + Filters, "View all", rows. */
export function RecentProjectsSkeleton() {
  return (
    <ListCard>
      <div className="space-y-3">
        {/* One row on desktop; below lg the search and Filters wrap under the title. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
          <div className="flex min-h-9 min-w-0 flex-1 items-center lg:flex-none"><Skeleton className="h-7 w-48" /></div>
          <ListPanelToolbarSkeleton className="order-last w-full lg:order-none lg:w-auto lg:flex-1 lg:justify-end" />
          <Skeleton className="h-5 w-16" />
        </div>
        <ListRowsSkeleton rows={6} columns={4} projectCards />
      </div>
    </ListCard>
  )
}
