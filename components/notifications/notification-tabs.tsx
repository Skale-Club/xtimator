'use client'

import Link from 'next/link'
import { useTranslation } from '@/lib/i18n/use-translation'
import { cn } from '@/lib/utils'

const TABS = [
  { key: 'notifications', href: '/notifications', label: 'Notifications' },
  { key: 'activity', href: '/notifications?tab=activity', label: 'Client activity' },
] as const

/** Notifications | Client activity, at the top of the /notifications page. */
export function NotificationTabs({ active }: { active: 'notifications' | 'activity' }) {
  const { t } = useTranslation()
  return (
    <nav aria-label={t('Notifications')} className="flex gap-5 border-b border-border">
      {TABS.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={tab.key === active ? 'page' : undefined}
          className={cn(
            '-mb-px flex h-11 items-center border-b-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring',
            tab.key === active
              ? 'border-primary font-medium text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {t(tab.label)}
        </Link>
      ))}
    </nav>
  )
}
