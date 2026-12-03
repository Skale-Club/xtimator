'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { PhoneInput } from '@/components/ui/phone-input'
import { clientPatchSchema, type ClientFormValues } from '@/lib/schemas/client'
import { updateClientFieldsAction } from '@/lib/actions/client'
import type { ClientDetail } from '@/lib/queries/clients'
import { useTranslation } from '@/lib/i18n/use-translation'
import { cn } from '@/lib/utils'

const GROUP_FIELDS = {
  name: ['name'], phone: ['phone'], email: ['email'],
  address: ['address', 'city', 'state', 'zip'],
  preferred_language: ['preferred_language'], notes: ['notes'],
} as const
type FieldGroup = keyof typeof GROUP_FIELDS
type EditableKey = keyof ClientFormValues

const LABELS: Record<EditableKey, string> = {
  name: 'Name', phone: 'Phone', email: 'Email', address: 'Street address',
  city: 'City', state: 'State', zip: 'ZIP', notes: 'Notes', preferred_language: 'Preferred estimate language',
}
const AUTOCOMPLETE: Partial<Record<EditableKey, string>> = {
  name: 'name', phone: 'tel', email: 'email', address: 'street-address',
  city: 'address-level2', state: 'address-level1', zip: 'postal-code',
}

export function ClientInlineField({ client, field, label, children, empty, heading, className, onSaved }: {
  client: ClientDetail
  field: FieldGroup
  label: string
  children: ReactNode
  empty?: boolean
  heading?: boolean
  className?: string
  onSaved: (patch: Partial<ClientDetail>) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const savingRef = useRef(false)
  const initialValuesRef = useRef<Partial<ClientFormValues>>({})
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState<Partial<ClientFormValues>>({})
  const [error, setError] = useState<string | null>(null)
  const fields = GROUP_FIELDS[field]

  useEffect(() => {
    if (editing) formRef.current?.querySelector<HTMLElement>('input, textarea, select')?.focus()
  }, [editing])

  function finish() {
    const active = document.activeElement
    const restoreFocus = active === document.body || (!!active && !!formRef.current?.contains(active))
    setEditing(false)
    if (restoreFocus) requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement === active) triggerRef.current?.focus()
    })
  }

  async function save() {
    if (savingRef.current) return
    const parsed = clientPatchSchema.safeParse(draft)
    if (!parsed.success) {
      setError(t(parsed.error.issues[0]?.message ?? 'Failed to update client. Please try again.'))
      return
    }
    const changedFields = fields.filter((key) => (parsed.data[key] ?? '') !== (initialValuesRef.current[key] ?? ''))
    if (changedFields.length === 0) {
      finish()
      return
    }
    const changes = Object.fromEntries(changedFields.map((key) => [key, parsed.data[key]]))
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const result = await updateClientFieldsAction(client.id, changes)
      if (result.error || !result.data) {
        setError(t(result.error || 'Failed to update client. Please try again.'))
        return
      }
      // Merge only this edit: another field may have saved in the meantime.
      onSaved(Object.fromEntries(changedFields.map((key) => [key, result.data[key]])))
      toast.success(t('Client updated'), { id: `client-updated-${client.id}`, position: 'top-center' })
      finish()
    } catch {
      setError(t('Failed to update client. Please try again.'))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  if (!editing) {
    const trigger = (
    <button
      ref={triggerRef}
      type="button"
      aria-label={`${t('Edit')}: ${t(label)}`}
      data-client-edit={field}
      onClick={() => {
        const initial = Object.fromEntries(fields.map((key) => [key, client[key] ?? '']))
        initialValuesRef.current = initial
        setDraft(initial)
        setError(null)
        setEditing(true)
      }}
      className={cn('group flex min-h-11 w-full min-w-0 items-start gap-2 rounded-lg p-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
    >
      <Pencil className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className={cn('min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]', empty && 'font-normal text-muted-foreground')}>{children}</span>
    </button>
    )
    return heading ? <h1 aria-label={client.name}>{trigger}</h1> : trigger
  }

  return (<>
    {heading && <h1 className="sr-only">{client.name}</h1>}
    <form
      ref={formRef}
      noValidate
      aria-label={`${t('Edit')}: ${t(label)}`}
      aria-busy={saving}
      data-client-editor={field}
      className="min-w-0 space-y-3 rounded-xl border border-border bg-background p-3"
      onSubmit={(event) => { event.preventDefault(); void save() }}
      onKeyDown={(event) => {
        // The phone country picker is portalled; its Escape belongs to that layer.
        if (event.defaultPrevented || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return
        if (event.key === 'Escape' && !savingRef.current) {
          event.preventDefault(); event.stopPropagation(); finish()
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault(); void save()
        }
      }}
    >
      {fields.map((key) => {
        const inputId = `${id}-${key}`
        const shared = {
          id: inputId, disabled: saving, 'aria-invalid': !!error,
          'aria-describedby': error ? `${id}-error` : undefined,
        }
        return (
          <div key={key} className="min-w-0 space-y-1.5">
            <label htmlFor={inputId} className="block text-xs font-medium text-muted-foreground">{t(LABELS[key])}</label>
            {key === 'preferred_language' ? (
              <select {...shared} value={draft[key] ?? ''} onChange={(e) => setDraft({ ...draft, [key]: e.target.value as ClientFormValues['preferred_language'] })} className="min-h-11 w-full min-w-0 rounded-md border border-field-border bg-field px-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <option value="">{t('Not set (follows company default)')}</option>
                <option value="en">English</option><option value="pt">Português</option><option value="es">Español</option>
              </select>
            ) : key === 'notes' ? (
              <Textarea {...shared} value={draft[key] ?? ''} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} className="min-h-28 text-base" />
            ) : key === 'phone' ? (
              <PhoneInput {...shared} value={draft[key] ?? ''} onChange={(value) => setDraft({ ...draft, [key]: value })} onEnter={() => { void save() }} autoComplete="tel" enterKeyHint="done" />
            ) : (
              <Input {...shared} type={key === 'email' ? 'email' : 'text'} autoComplete={AUTOCOMPLETE[key]} autoCapitalize={key === 'email' ? 'none' : undefined} value={draft[key] ?? ''} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} className="min-h-11 text-base" />
            )}
          </div>
        )
      })}
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-[hsl(var(--destructive-text))]">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={saving} onClick={finish}>{t('Cancel')}</Button>
        <Button type="submit" size="sm" className="min-h-11" disabled={saving}>{t(saving ? 'Saving...' : 'Save')}</Button>
      </div>
    </form>
  </>)
}
