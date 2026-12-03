'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import * as React from 'react'
import { useState, useTransition, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { Check, ChevronRight, UserPlus, X } from 'lucide-react'
import { toast } from 'sonner'

import { linkProjectToClient, unlinkProjectFromClient } from '@/lib/actions/project'
import { EditPencil } from '@/components/workspace/estimate/edit-pencil'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardContent, CardTitle } from '@/components/ui/card'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Command,
  CommandInput,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandEmpty,
} from '@/components/ui/command'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BottomSheetCloseButton, BottomSheetContent } from '@/components/ui/bottom-sheet'
import { useIsPhone } from '@/components/ui/use-is-phone'
import { useTranslation } from '@/lib/i18n/use-translation'

// ---------------------------------------------------------------------------
// Phase 162-02 (DOCUX-02, DOCUX-03) — the ONE consolidated ClientPicker.
// Replaces LinkClientInline (was inline in estimate-document.tsx),
// LinkClientButton (was components/workspace/link-client-button.tsx),
// LinkClientCard (was components/workspace/link-client-card.tsx), and
// InlineClientPicker (was inline in projects/project-table.tsx — the `cell`
// variant). Adds a NEW `billTo` variant for the Bill To pencil affordance
// that 162-03 wires into estimate-document.tsx, and a first-class Unlink
// footer action that only renders when currentClientId !== null (the legacy
// pickers couldn't unlink at all).
//
// Locked API — no escape-hatch render props (PITFALLS.md #4). New variants
// or capabilities must land as first-class props with their own tests.
// ---------------------------------------------------------------------------

export type ClientPickerVariant = 'card' | 'button' | 'inline' | 'billTo' | 'cell' | 'anchor' | 'capture'

export interface ClientPickerProps {
  projectId: string
  currentClientId: string | null
  variant: ClientPickerVariant
  /** `cell` variant only: linked client's name, rendered as the trigger. */
  clientName?: string | null
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'right' | 'bottom' | 'left'
  onLinked?: (clientId: string) => void
  onUnlinked?: () => void
  /** When set, renders a "New client" footer action that closes the popover. */
  onCreateNew?: () => void
  /** Radix `modal` for the picker's own popover. Set it when the picker is
   *  nested inside ANOTHER dismissable layer (e.g. the estimate's presentation
   *  settings popover/sheet): without it, a pointer-down inside this picker
   *  reads as "outside" to the parent layer and collapses it mid-selection. */
  modal?: boolean
  className?: string
  /** Capture toolbar: restore focus after the new-client form closes. */
  triggerRef?: React.RefObject<HTMLButtonElement | null>
  /** Controlled open state. Used by the `anchor` variant, which has no
   *  trigger of its own: something else (a menu item) opens it, and the popover
   *  hangs off the bottom edge of the picker's relatively positioned parent. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

interface ClientSearchItem {
  id: string
  name: string
  email: string | null
  phone: string | null
}

export function ClientPicker({ triggerRef, ...props }: ClientPickerProps): React.JSX.Element {
  const { t } = useTranslation()
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = props.open ?? uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (props.open === undefined) setUncontrolledOpen(next)
    props.onOpenChange?.(next)
  }
  const [search, setSearch] = useState('')
  const isPhone = useIsPhone()

  function handleLink(clientId: string): void {
    startTransition(async () => {
      const result = await linkProjectToClient(props.projectId, clientId)
      if ('error' in result && result.error) {
        toast.error(localizedNotice(t, result.error))
        return
      }
      toast.success(localizedNotice(t, 'Client linked'))
      setOpen(false)
      props.onLinked?.(clientId)
      router.refresh()
    })
  }

  function handleUnlink(): void {
    startTransition(async () => {
      const result = await unlinkProjectFromClient(props.projectId)
      if ('error' in result && result.error) {
        toast.error(localizedNotice(t, result.error))
        return
      }
      toast.success(localizedNotice(t, 'Client unlinked'))
      setOpen(false)
      props.onUnlinked?.()
      router.refresh()
    })
  }

  // -------------------------------------------------------------------------
  // Variant-specific trigger. Locked API: no arbitrary render-prop escape
  // hatches (see PITFALLS.md #4). New variants must be enumerated here.
  // -------------------------------------------------------------------------
  let trigger: React.JSX.Element
  switch (props.variant) {
    case 'capture':
      trigger = (
        <PopoverTrigger asChild>
          <button
            type="button"
            ref={triggerRef}
            aria-label={t(props.currentClientId ? 'Change client' : 'Add client')}
            title={props.currentClientId ? t('Client linked') : t('Add client')}
            className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-[50px] sm:w-[50px]"
            data-testid="capture-client"
          >
            <UserPlus className="h-[22px] w-[22px]" aria-hidden />
            {props.currentClientId && (
              <span className="absolute -right-0.5 -top-0.5 flex size-5 items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground">
                <Check className="size-3" aria-hidden />
              </span>
            )}
          </button>
        </PopoverTrigger>
      )
      break
    case 'anchor':
      trigger = <PopoverAnchor aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-0" />
      break
    case 'card':
      trigger = (
        <Card variant="glass">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">{t('Link a Client')}</CardTitle>
              <UserPlus className="h-5 w-5 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t(
                'This project is not linked to a client. Link a client to keep track of who’s requesting the work.'
              )}
            </p>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="w-full">
                <UserPlus className="mr-2 h-4 w-4" />
                {t('Link Client')}
              </Button>
            </PopoverTrigger>
          </CardContent>
        </Card>
      )
      break
    case 'button':
      trigger = (
        <PopoverTrigger asChild>
          {/* A full-width row: it sits in the Estimate options panel's Client card. */}
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <UserPlus className="h-4 w-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 text-[15px] font-medium text-foreground">{t('Link a client')}</span>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </PopoverTrigger>
      )
      break
    case 'inline':
      trigger = (
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex items-center gap-1.5 text-lg text-muted-foreground italic hover:text-foreground transition-colors group"
          >
            <UserPlus className="h-4 w-4 flex-shrink-0" />
            <span>{t('No client linked')}</span>
          </button>
        </PopoverTrigger>
      )
      break
    case 'billTo':
      trigger = (
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t(props.currentClientId ? 'Change client' : 'Link a client')}
            className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md p-2 text-foreground transition-colors hover:bg-muted focus-visible:bg-muted"
          >
            <EditPencil />
          </button>
        </PopoverTrigger>
      )
      break
    case 'cell':
      trigger = (
        <PopoverTrigger asChild>
          {props.clientName ? (
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              title={t('Change client')}
              className="-my-2 max-w-full truncate py-2 text-left text-muted-foreground transition-colors hover:text-foreground hover:underline underline-offset-2"
            >
              {props.clientName}
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              className="-my-2 whitespace-nowrap py-2 text-muted-foreground/40 hover:text-primary transition-colors hover:underline underline-offset-2"
            >
              + {t('Add client')}
            </button>
          )}
        </PopoverTrigger>
      )
      break
  }

  const popoverWidth = props.variant === 'card' ? 'w-[350px]' : 'w-[320px]'

  // The same search + list + footer in both placements: a popover on desktop,
  // the app's bottom sheet on phones.
  const pickerBody = (
    /*
      shouldFilter={false} — we do our own case-insensitive substring match
      on name+email inside ClientList. cmdk's built-in filter would otherwise
      run over `value={c.id}` (a UUID) and clobber the visible list; the
      three legacy pickers had this same latent bug, unnoticed because their
      test coverage never exercised typed search.
    */
    <Command shouldFilter={false} className={isPhone ? 'min-h-0 flex-1 bg-transparent' : undefined}>
      <CommandInput
        placeholder={t('Search clients...')}
        value={search}
        onValueChange={setSearch}
        className={isPhone ? 'text-base' : undefined}
      />
      <ClientList search={search} onSelect={handleLink} />
      {(props.onCreateNew || props.currentClientId != null) && (
        <div className="border-t border-border px-2 py-1">
          {props.onCreateNew && (
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                props.onCreateNew?.()
              }}
              className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent transition-colors max-sm:min-h-11"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {t('New client')}
            </button>
          )}
          {props.currentClientId != null && (
            <button
              type="button"
              onClick={handleUnlink}
              className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-destructive/10 hover:text-destructive transition-colors max-sm:min-h-11"
            >
              <X className="h-3.5 w-3.5" />
              {t('Unlink client')}
            </button>
          )}
        </div>
      )}
    </Command>
  )

  return (
    <Popover open={open} onOpenChange={setOpen} modal={props.modal}>
      {trigger}
      {isPhone ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <BottomSheetContent desktopClassName="sm:max-w-md">
            <DialogHeader
              data-sheet-drag=""
              className="flex shrink-0 touch-none flex-row items-center justify-between gap-3 pl-5 pr-3 pt-1 pb-1 text-left"
            >
              <DialogTitle className="text-[19px] leading-tight font-semibold tracking-tight">{t('Link a client')}</DialogTitle>
              <BottomSheetCloseButton label={t('Close')} />
              <DialogDescription className="sr-only">{t('Search clients...')}</DialogDescription>
            </DialogHeader>
            <div className="flex min-h-0 flex-1 flex-col px-2 pb-3">{pickerBody}</div>
          </BottomSheetContent>
        </Dialog>
      ) : (
        <PopoverContent
          align={props.align ?? (props.variant === 'button' ? 'end' : 'start')}
          side={props.side ?? (props.variant === 'button' ? 'top' : 'bottom')}
          className={`${popoverWidth} p-0`}
        >
          {pickerBody}
        </PopoverContent>
      )}
    </Popover>
  )
}

function ClientList({
  search,
  onSelect,
}: {
  search: string
  onSelect: (id: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [clients, setClients] = useState<ClientSearchItem[] | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/clients')
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return
        setClients(Array.isArray(data) ? data : [])
      })
      .catch(() => {
        if (!cancelled) setClients([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (clients === null) return <CommandEmpty>{t('Loading clients...')}</CommandEmpty>

  const q = search.toLowerCase()
  const filtered = clients.filter(
    (c) => c.name.toLowerCase().includes(q) || (c.email ?? '').toLowerCase().includes(q)
  )

  if (filtered.length === 0) return <CommandEmpty>{t('No clients found.')}</CommandEmpty>

  return (
    <CommandList>
      <CommandGroup>
        {filtered.map((c) => (
          <CommandItem key={c.id} value={c.id} onSelect={() => onSelect(c.id)}>
            <div className="flex flex-col">
              <span>{c.name}</span>
              {c.email && (
                <span className="text-xs text-muted-foreground">{c.email}</span>
              )}
            </div>
          </CommandItem>
        ))}
      </CommandGroup>
    </CommandList>
  )
}
