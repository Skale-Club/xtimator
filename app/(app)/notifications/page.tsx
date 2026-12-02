import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getAuthClaims } from '@/lib/queries/auth'
import { listNotificationsPage } from '@/lib/notifications/queries'
import {
  EVENT_CATEGORIES,
  type EventCategory,
} from '@/lib/notifications/event-types'
import { getActiveCompany } from '@/lib/queries/active-company'
import { getClientActivity } from '@/lib/queries/client-activity'
import { ClientActivityList } from '@/components/notifications/client-activity-list'
import { NotificationList } from '@/components/notifications/NotificationList'
import { NotificationTabs } from '@/components/notifications/notification-tabs'

export const metadata = { title: 'Notifications' }

const PAGE_SIZE = 50

function parseCategory(raw: string | undefined): EventCategory | null {
  if (!raw) return null
  // Derive category set from EVENT_CATEGORIES to avoid drift.
  const known: ReadonlySet<EventCategory> = new Set(
    Object.values(EVENT_CATEGORIES).filter((category) => category !== '_dropped'),
  )
  return known.has(raw as EventCategory) ? (raw as EventCategory) : null
}

interface PageProps {
  searchParams?: Promise<{
    tab?: string
    category?: string
    unread?: string
    cursor?: string
  }>
}

export default async function NotificationsPage({ searchParams }: PageProps) {
  const claims = await getAuthClaims()
  if (!claims) redirect('/?auth=login')

  const sp = (await searchParams) ?? {}
  const supabase = await createClient()

  if (sp.tab === 'activity') {
    const activeCompany = await getActiveCompany()
    if (!activeCompany) redirect('/onboarding')
    const rows = await getClientActivity(supabase, activeCompany.id, 30)
    return (
      <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
        <NotificationTabs active="activity" />
        <ClientActivityList rows={rows} />
      </div>
    )
  }

  const { data: company } = await supabase
    .from('companies')
    .select('id')
    .eq('user_id', claims.sub)
    .single()
  if (!company) redirect('/onboarding')

  const category = parseCategory(sp.category)
  const unreadOnly = sp.unread === '1'
  const cursor = sp.cursor ?? null

  const { items, nextCursor } = await listNotificationsPage({
    companyId: company.id as string,
    userId: claims.sub as string,
    category,
    unreadOnly,
    cursor,
    limit: PAGE_SIZE,
  })

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <NotificationTabs active="notifications" />
      <NotificationList
        items={items}
        nextCursor={nextCursor}
        category={category}
        unreadOnly={unreadOnly}
      />
    </div>
  )
}
