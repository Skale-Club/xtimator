import { ListPage } from '@/components/ui/list-page'
import { ListPanelToolbarSkeleton, ListRowsSkeleton } from '@/components/ui/list-skeleton'

/** Mirrors the Projects screen: card, search + Filters, rows. */
export default function ProjectsLoading() {
  return (
    <ListPage>
      <div className="space-y-3">
        <ListPanelToolbarSkeleton />
        <ListRowsSkeleton rows={8} columns={4} projectCards />
      </div>
    </ListPage>
  )
}
