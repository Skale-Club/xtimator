'use client'

import { Mail, Phone, MapPin, FileText, Languages } from 'lucide-react'
import type { ClientDetail } from '@/lib/queries/clients'
import { formatClientPhone } from '@/lib/phone/format'
import { useTranslation } from '@/lib/i18n/use-translation'
import { ClientInlineField } from './client-inline-field'

interface ClientInfoGridProps {
  client: ClientDetail
  onClientUpdated: (patch: Partial<ClientDetail>) => void
}

const LANGUAGE_NAMES: Record<string, string> = { en: 'English', pt: 'Português', es: 'Español' }

/** Contact values open editors here; call/message/email stay in the header. */
export function ClientInfoGrid({ client, onClientUpdated }: ClientInfoGridProps) {
  const { t } = useTranslation()
  const fullAddress = [client.address, client.city, client.state, client.zip].filter(Boolean).join(', ')
  const rows = [
    { field: 'phone' as const, label: 'Phone', icon: Phone, value: client.phone ? formatClientPhone(client.phone) : t('No phone'), empty: !client.phone },
    { field: 'email' as const, label: 'Email', icon: Mail, value: client.email || t('No email'), empty: !client.email },
    { field: 'address' as const, label: 'Address', icon: MapPin, value: fullAddress || t('No address'), empty: !fullAddress },
    { field: 'preferred_language' as const, label: 'Preferred estimate language', icon: Languages, value: client.preferred_language ? LANGUAGE_NAMES[client.preferred_language] ?? client.preferred_language : t('Not set (follows company default)'), empty: !client.preferred_language },
  ]

  return (
    <section aria-labelledby="client-details-heading" className="rounded-[var(--radius-lg)] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 shadow-[var(--shadow-glass)] sm:p-5">
      <h2 id="client-details-heading" className="mb-3 text-sm font-semibold">{t('Contact and details')}</h2>
      <ul className="space-y-3">
        {rows.map((row) => (
          <li key={row.field} className="flex min-w-0 items-start gap-2 text-sm">
            <row.icon className="mt-3 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <span className="px-2 text-xs text-muted-foreground">{t(row.label)}</span>
              <ClientInlineField client={client} field={row.field} label={row.label} empty={row.empty} onSaved={onClientUpdated}>{row.value}</ClientInlineField>
            </div>
          </li>
        ))}
      </ul>
      {fullAddress && <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress)}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><MapPin className="size-4" aria-hidden />{t('Open in Maps')}</a>}
      <div className="mt-4 border-t border-[var(--glass-border)] pt-4">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><FileText className="size-4 text-muted-foreground" aria-hidden />{t('Notes')}</h3>
        <ClientInlineField client={client} field="notes" label="Notes" empty={!client.notes} onSaved={onClientUpdated} className="text-sm leading-relaxed">{client.notes || t('No notes')}</ClientInlineField>
      </div>
    </section>
  )
}
