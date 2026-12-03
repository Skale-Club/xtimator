'use client'


import { T } from '@/components/i18n/t'
import { useState } from 'react'
import { Check, ChevronsUpDown, X, Plus, SprayCan, Sofa, Droplets, Paintbrush, TreePine, Zap, Wrench, Hammer, Home, Fan, HousePlus, HardHat, Ruler, MoreHorizontal } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import { INDUSTRIES, getIndustryLabel } from '@/lib/industries'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { BottomSheetCloseButton, BottomSheetContent } from '@/components/ui/bottom-sheet'
import { useIsPhone } from '@/components/ui/use-is-phone'
import { useTranslation } from '@/lib/i18n/use-translation'

const ICON_MAP: Record<string, LucideIcon> = {
  SprayCan,
  Sofa,
  Droplets,
  Paintbrush,
  TreePine,
  Zap,
  Wrench,
  Hammer,
  Home,
  Fan,
  HousePlus,
  HardHat,
  Ruler,
  MoreHorizontal,
}

interface IndustrySelectorProps {
  /** Selected predefined industry ids. */
  value: string[]
  /** Tenant-specific custom industry labels. */
  customValues: string[]
  onChange: (ids: string[]) => void
  onCustomChange: (customs: string[]) => void
  placeholder?: string
  disabled?: boolean
}

export function IndustrySelector({
  value,
  customValues,
  onChange,
  onCustomChange,
  placeholder,
  disabled = false,
}: IndustrySelectorProps) {
  const { t, tn } = useTranslation()
  const [open, setOpen] = useState(false)
  const isPhone = useIsPhone()
  const [search, setSearch] = useState('')

  const selectedCount = value.length + customValues.length

  const searchLower = search.trim().toLowerCase()
  const searchLabel = search.trim()

  const localizedIndustries = INDUSTRIES.map(industry => ({ ...industry, localizedLabel: t(industry.label) }))
  const predefinedOptions = localizedIndustries.filter(industry => (
    industry.label.toLowerCase().includes(searchLower) ||
    industry.localizedLabel.toLowerCase().includes(searchLower)
  ))
  const serviceLabel = (id: string) =>
    localizedIndustries.find(industry => industry.id === id)?.localizedLabel ?? getIndustryLabel(id)

  const customOptions = customValues.filter(custom => custom.toLowerCase().includes(searchLower))

  const canCreateCustom =
    searchLabel.length > 0 &&
    !value.some((id) => [getIndustryLabel(id), serviceLabel(id)].some(label => label.toLowerCase() === searchLower)) &&
    !customValues.some((c) => c.toLowerCase() === searchLower)

  function toggleKnown(id: string) {
    const next = value.includes(id) ? value.filter((v) => v !== id) : [...value, id]
    onChange(next)
  }

  function addCustom(label: string) {
    const trimmed = label.trim()
    if (!trimmed) return
    if (customValues.some((c) => c.toLowerCase() === trimmed.toLowerCase())) return
    onCustomChange([...customValues, trimmed])
    setSearch('')
  }

  function removeCustom(label: string) {
    onCustomChange(customValues.filter((c) => c !== label))
  }

  function removeKnown(id: string) {
    onChange(value.filter((v) => v !== id))
  }

  const triggerButton = (
      <Button
        type="button"
        variant="outline"
        role="combobox"
        aria-expanded={open}
        disabled={disabled}
        className="w-full justify-between min-h-[44px] h-auto py-2 px-3"
      >
        <span className={cn('truncate', selectedCount === 0 && 'text-muted-foreground')}>
          {selectedCount > 0
            ? tn('{count} service selected', '{count} services selected', selectedCount)
            : placeholder ?? t('Select services...')}
        </span>
        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
      </Button>
  )

  const picker = (
      <Command
        filter={() => 1}
        className="border-0 shadow-none"
      >
        <CommandInput
          placeholder={t('Search or add a service...')}
          value={search}
          onValueChange={setSearch}
        />
        <CommandList className="max-h-[320px]">
          <CommandEmpty className="py-0">
            {canCreateCustom ? (
              <button
                type="button"
                onClick={() => {
                  addCustom(searchLabel)
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2 px-2 py-3 text-sm text-left transition-colors hover:bg-accent"
              >
                <Plus className="h-4 w-4 text-primary" />
                <span>
                  <T text={"Create"} /> <span className="font-medium">&quot;{searchLabel}&quot;</span>
                </span>
              </button>
            ) : (
              <span className="block py-6 text-center text-sm"><T text={"No services found."} /></span>
            )}
          </CommandEmpty>

          {customOptions.length > 0 && (
            <CommandGroup heading={t('Your custom services')}>
              {customOptions.map((custom) => {
                const selected = customValues.includes(custom)
                return (
                  <CommandItem
                    key={`custom-${custom}`}
                    value={`custom:${custom}`}
                    onSelect={() => {
                      if (selected) {
                        removeCustom(custom)
                      } else {
                        addCustom(custom)
                      }
                    }}
                    className="cursor-pointer"
                  >
                    <MoreHorizontal className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1">{custom}</span>
                    <Check
                      className={cn(
                        'ml-auto h-4 w-4 shrink-0',
                        selected ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}

          {predefinedOptions.length > 0 && (
            <CommandGroup heading={t('Common services')}>
              {predefinedOptions.map((industry) => {
                const Icon = ICON_MAP[industry.icon]
                const selected = value.includes(industry.id)
                return (
                  <CommandItem
                    key={industry.id}
                    value={industry.id}
                    onSelect={() => toggleKnown(industry.id)}
                    className="cursor-pointer"
                  >
                    {Icon && <Icon className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />}
                    <span className="flex-1">{industry.localizedLabel}</span>
                    <Check
                      className={cn(
                        'ml-auto h-4 w-4 shrink-0',
                        selected ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}

          {canCreateCustom && (predefinedOptions.length > 0 || customOptions.length > 0) && (
            <CommandGroup heading={t('Create new')}>
              <CommandItem
                value={`create:${searchLabel}`}
                onSelect={() => {
                  addCustom(searchLabel)
                  setOpen(false)
                }}
                className="cursor-pointer"
              >
                <Plus className="mr-2 h-4 w-4 shrink-0 text-primary" />
                <span>
                  <T text={"Create"} /> <span className="font-medium">&quot;{searchLabel}&quot;</span>
                </span>
              </CommandItem>
            </CommandGroup>
          )}
        </CommandList>
      </Command>
  )

  return (
    <div className="space-y-2">
      {isPhone ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>{triggerButton}</DialogTrigger>
          <BottomSheetContent desktopClassName="sm:max-w-md" data-testid="industry-sheet">
            <DialogHeader
              data-sheet-drag=""
              className="flex shrink-0 flex-row items-center justify-between gap-3 pb-2 pl-6 pr-3 pt-1 text-left touch-none"
            >
              <DialogTitle className="text-[19px] font-semibold leading-tight tracking-tight"><T text={"Services"} /></DialogTitle>
              <BottomSheetCloseButton label={t('Close')} />
              <DialogDescription className="sr-only"><T text={"Search, pick or add the services you offer."} /></DialogDescription>
            </DialogHeader>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-4 [&_[cmdk-list]]:max-h-[52dvh]">{picker}</div>
          </BottomSheetContent>
        </Dialog>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
          <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
            {picker}
          </PopoverContent>
        </Popover>
      )}

      {selectedCount > 0 && (
        <div className="flex flex-wrap gap-2">
          {value.map((id) => (
            <Badge
              key={id}
              variant="secondary"
              className="gap-1 pl-2 pr-1 py-1"
            >
              {serviceLabel(id)}
              <button
                type="button"
                onClick={() => removeKnown(id)}
                className="ml-1 rounded-full p-0.5 hover:bg-secondary-foreground/10"
                aria-label={t('Remove {service}', { service: serviceLabel(id) })}
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
          {customValues.map((custom) => (
            <Badge
              key={`custom-${custom}`}
              variant="outline"
              className="gap-1 pl-2 pr-1 py-1"
            >
              {custom}
              <button
                type="button"
                onClick={() => removeCustom(custom)}
                className="ml-1 rounded-full p-0.5 hover:bg-secondary-foreground/10"
                aria-label={t('Remove {service}', { service: custom })}
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  )
}
