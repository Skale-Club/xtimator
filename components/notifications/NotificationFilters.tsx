'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useTransition } from 'react'
import {
  DollarSign,
  FileText,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { EventCategory } from '@/lib/notifications/event-types'
import { useTranslation } from '@/lib/i18n/use-translation'

// Phase 104: only the 3 visible categories are filterable.
export const CATEGORY_ICONS: Partial<Record<EventCategory, LucideIcon>> = {
  estimate: FileText,
  billing: DollarSign,
  system: Wrench,
}

export const CATEGORY_LABELS: Partial<Record<EventCategory, string>> = {
  estimate: 'Estimates',
  billing: 'Billing',
  system: 'System',
}

const ORDER: EventCategory[] = ['estimate', 'billing', 'system']

export interface NotificationFiltersProps {
  category: EventCategory | null
  unreadOnly: boolean
  search: string
  onSearchChange: (v: string) => void
  /** Optional: emit raw filter changes (for tests). When omitted, falls back to URL nav. */
  onCategoryChange?: (next: EventCategory | null) => void
  onUnreadChange?: (next: boolean) => void
}

export function NotificationFilters({
  category,
  unreadOnly,
  search,
  onSearchChange,
  onCategoryChange,
  onUnreadChange,
}: NotificationFiltersProps) {
  const { t } = useTranslation()
  const router = useRouter()
  const params = useSearchParams()
  const [, startTransition] = useTransition()

  const pushParams = useCallback(
    (mutate: (sp: URLSearchParams) => void) => {
      const sp = new URLSearchParams(params?.toString() ?? '')
      sp.delete('cursor') // reset pagination on filter change
      mutate(sp)
      const qs = sp.toString()
      startTransition(() => {
        router.push(qs ? `/notifications?${qs}` : '/notifications')
      })
    },
    [params, router],
  )

  const setCategory = (next: EventCategory | null) => {
    if (onCategoryChange) {
      onCategoryChange(next)
      return
    }
    pushParams((sp) => {
      if (next) sp.set('category', next)
      else sp.delete('category')
    })
  }

  const setUnread = (next: boolean) => {
    if (onUnreadChange) {
      onUnreadChange(next)
      return
    }
    pushParams((sp) => {
      if (next) sp.set('unread', '1')
      else sp.delete('unread')
    })
  }

  return (
    <div
      data-testid="notification-filters"
      className="flex min-w-0 items-start gap-2.5"
    >
      <div className="-m-1 flex min-w-0 items-center gap-2 overflow-x-auto overscroll-x-contain p-1 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
        <button
          type="button"
          aria-pressed={category === null}
          onClick={() => setCategory(null)}
          className={cn(
            'inline-flex min-h-9 items-center rounded-full border px-3.5 py-1 text-xs font-medium transition-colors',
            category === null
              ? 'gradient-brand text-white border-transparent'
              : 'border-border text-foreground hover:bg-accent',
          )}
        >
          {t('All')}
        </button>
        <button
          type="button"
          aria-pressed={unreadOnly}
          onClick={() => setUnread(!unreadOnly)}
          className={cn(
            'inline-flex min-h-9 items-center rounded-full border px-3.5 py-1 text-xs font-medium transition-colors',
            unreadOnly
              ? 'bg-primary text-primary-foreground border-transparent'
              : 'border-border text-foreground hover:bg-accent',
          )}
          data-testid="filter-unread"
        >
          {t('Unread only')}
        </button>
        {ORDER.map((cat) => {
          const Icon = CATEGORY_ICONS[cat] ?? Wrench
          const active = category === cat
          return (
            <button
              key={cat}
              type="button"
              aria-pressed={active}
              data-testid={`filter-cat-${cat}`}
              onClick={() => setCategory(active ? null : cat)}
              className={cn(
                'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-medium transition-colors',
                active
                  ? 'gradient-brand text-white border-transparent'
                  : 'border-border text-foreground hover:bg-accent',
              )}
            >
              <Icon className="h-3 w-3" aria-hidden="true" />
              {CATEGORY_LABELS[cat] ? t(CATEGORY_LABELS[cat]!) : null}
            </button>
          )
        })}
      </div>

      <Input
        type="search"
        aria-label={t('Search notifications…')}
        placeholder={t('Search notifications…')}
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        data-testid="filter-search"
        className="h-9 w-1/3 min-w-28 max-w-48 shrink-0"
      />
    </div>
  )
}

// Helper used by list rows. Legacy / `_dropped` feed rows fall back to Wrench.
export function categoryIconFor(category: EventCategory): LucideIcon {
  return CATEGORY_ICONS[category] ?? Wrench
}

// re-export Badge so consumers don't need a second import
export { Badge }
