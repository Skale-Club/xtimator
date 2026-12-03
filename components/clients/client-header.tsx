'use client'

import { Phone, MessageSquare, Mail } from 'lucide-react'
import { ClientAvatarUpload } from '@/components/clients/client-avatar-upload'
import { ClientDetailActions } from '@/components/clients/client-detail-actions'
import { formatShortDate, localeFor } from '@/components/clients/client-list'
import { formatMoney } from '@/lib/money/currency'
import type { ClientDetail } from '@/lib/queries/clients'
import { useClientReady } from '@/hooks/use-client-ready'
import { useTranslation } from '@/lib/i18n/use-translation'
import { cn } from '@/lib/utils'
import { ClientInlineField } from './client-inline-field'

interface ClientHeaderProps {
  client: ClientDetail
  onClientUpdated: (patch: Partial<ClientDetail>) => void
  currencyCode: string
  totalValue: number
  activeCount: number
  lastActivityAt: string | null
}

/**
 * Top of the client page. Desktop: avatar, name and place on the left; call /
 * message / email and ⋯ (delete) on the right, with stats underneath.
 * Phone: name with ⋯, three contact buttons, and a 2x2 stats grid.
 */
export function ClientHeader({ client, onClientUpdated, currencyCode, totalValue, activeCount, lastActivityAt }: ClientHeaderProps) {
  const { t, language } = useTranslation()
  const locale = localeFor(language)
  const place = [client.city, client.state].filter(Boolean).join(', ')
  // Viewer-time-zone dates are formatted only after hydration (the server renders in UTC).
  const clientReady = useClientReady()
  const since = clientReady ? new Date(client.created_at).toLocaleDateString(locale, { month: 'short', year: 'numeric' }) : '—'

  const contacts = [
    client.phone && { key: 'call', href: `tel:${client.phone}`, icon: Phone, label: t('Call') },
    client.phone && { key: 'message', href: `sms:${client.phone}`, icon: MessageSquare, label: t('Message') },
    client.email && { key: 'email', href: `mailto:${client.email}`, icon: Mail, label: t('Email') },
  ].filter(Boolean) as Array<{ key: string; href: string; icon: typeof Phone; label: string }>

  const stats = [
    { label: t('Total in estimates'), value: formatMoney(totalValue, currencyCode, { minimumFractionDigits: 0, maximumFractionDigits: 0 }) },
    { label: t('Active projects'), value: String(activeCount) },
    { label: t('Projects'), value: String(client.project_count) },
    { label: t('Last activity'), value: clientReady && lastActivityAt ? formatShortDate(lastActivityAt, locale) : '—' },
  ]

  return (
    <section
      aria-label={client.name}
      className="rounded-[var(--radius-lg)] border border-[var(--glass-border)] bg-[var(--glass-bg)] shadow-[var(--shadow-glass)]"
    >
      <div className="flex flex-col gap-4 p-4 sm:p-6 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <ClientAvatarUpload clientId={client.id} clientName={client.name} logoUrl={client.logo_url} className="size-14 sm:size-16" />
          <div className="min-w-0 flex-1">
            <div className="break-words text-[clamp(22px,3vw,32px)] font-semibold leading-tight tracking-[-0.02em]"><ClientInlineField client={client} field="name" label="Name" heading onSaved={onClientUpdated} className="-ml-2 font-semibold">{client.name}</ClientInlineField></div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {place ? `${place} · ` : ''}{t('Client since')} {since}
            </p>
          </div>
          {/* Phone: destructive actions next to the name */}
          <div className="self-start md:hidden">
            <ClientDetailActions client={client} />
          </div>
        </div>

        {/* Desktop actions */}
        <div className="hidden shrink-0 items-center gap-2 md:flex">
          {contacts.map((c) => (
            <a
              key={c.key}
              href={c.href}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--glass-border)] px-3 text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <c.icon className="h-4 w-4 text-muted-foreground" />
              {c.label}
            </a>
          ))}
          <ClientDetailActions client={client} />
        </div>

        {/* Phone: big contact buttons */}
        {contacts.length > 0 && (
          <div className={cn('grid gap-2 md:hidden', contacts.length === 3 ? 'grid-cols-3' : contacts.length === 2 ? 'grid-cols-2' : 'grid-cols-1')}>
            {contacts.map((c) => (
              <a
                key={c.key}
                href={c.href}
                className="flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl border border-[var(--glass-border)] bg-card text-sm font-medium active:bg-muted"
              >
                <c.icon className="h-5 w-5 text-primary" />
                {c.label}
              </a>
            ))}
          </div>
        )}
      </div>

      {/* Stats: slim strip on desktop, 2x2 on a phone */}
      <dl className="grid grid-cols-2 border-t border-[var(--glass-border)] md:grid-cols-4">
        {stats.map((s, i) => (
          <div
            key={s.label}
            className={cn(
              'min-w-0 px-4 py-3 sm:px-6',
              i % 2 === 1 && 'border-l border-[var(--glass-border)]',
              i >= 2 && 'border-t border-[var(--glass-border)] md:border-t-0',
              i === 2 && 'md:border-l',
            )}
          >
            <dt className="truncate text-xs text-muted-foreground">{s.label}</dt>
            <dd className="mt-0.5 truncate text-lg font-semibold tabular-nums">{s.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
