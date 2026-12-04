'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { MoreHorizontal, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { openModalParam, openNewProjectModal } from '@/lib/utils/modal-url'
import { NAV_ITEMS } from './nav-items'
import { NavigationPending } from './navigation-pending'
import { useTranslation } from '@/lib/i18n/use-translation'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

// Map from href to data-tour value — mirrors sidebar targets for mobile (Phase 74)
const TOUR_TARGET: Record<string, string> = {
  '/projects/new':        'new-project',
  '/projects':            'projects',
  '/clients':             'clients',
  '/price-book': 'price-book',
}

export function BottomNav({ isDemo }: { isDemo?: boolean }) {
  const pathname = usePathname()
  const { t } = useTranslation()

  function openModal(modalValue: string) {
    // History API → flips the dialog instantly with no RSC page re-render.
    if (modalValue === 'new-project') openNewProjectModal()
    else openModalParam(modalValue)
  }

  // Split visible items into the ones shown directly on the bar and the ones
  // tucked inside the "More" overflow menu. quick-260724 (SEED-050): userMenu
  // items (Settings) live in the top-right avatar dropdown now, so they
  // are excluded here entirely; Price Book lost its `overflow` flag and is a
  // normal bar item, which empties the overflow set → the "More" button drops.
  const visibleItems = NAV_ITEMS.filter((item) => !(isDemo && item.demoHidden) && !item.userMenu)
  const barItems = visibleItems.filter((item) => !item.overflow)
  const overflowItems = visibleItems.filter((item) => item.overflow)

  // Reorder so the primary CTA sits in the dead center of the bar, leaving the
  // rightmost slot for the "More" button (ceil splits the extra to the left).
  const primary = barItems.find((item) => item.primary)
  const rest = barItems.filter((item) => !item.primary)
  const leftCount = Math.ceil(rest.length / 2)
  const orderedItems = primary
    ? [...rest.slice(0, leftCount), primary, ...rest.slice(leftCount)]
    : barItems

  return (
    <nav
      data-testid="bottom-nav"
      data-shell="bottom-nav"
      // pb: full safe-area inset left a ~34px dead strip under the buttons on
      // iOS PWA, making them float far above the screen base. Subtract 14px so
      // the bar hugs the base while still clearing the home indicator; max()
      // keeps browsers without an inset (env = 0) at pb-0 exactly as before.
      data-hide-on-keyboard
      className="fixed bottom-0 left-0 right-0 z-50 flex items-center border-t border-border bg-background md:hidden pb-[max(calc(env(safe-area-inset-bottom,_0px)_-_14px),0px)]"
    >
      {orderedItems.map((item) => {
        const isActive =
          pathname === item.href || pathname.startsWith(item.href + '/')
        const Icon = item.icon
        const dataTour = TOUR_TARGET[item.href] ?? undefined
        const itemClass = cn(
          'relative flex flex-1 basis-0 min-h-[44px] min-w-[44px] flex-col items-center justify-center px-3 py-2 transition-colors duration-150',
          isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
          item.primary && 'relative'
        )
        // The primary CTA keeps a regular 20px icon slot so its label sits on the
        // same line as the others; the brand circle hangs off that slot's bottom
        // edge and rises past the bar's top border, floating over the content.
        // No ring: a background-colored ring read as a black outline over the
        // content above the bar. A plain, larger "+" replaces the folder icon.
        const iconEl = item.primary ? (
          <span className="relative h-5 w-5">
            <span className="absolute bottom-0 left-1/2 flex h-12 w-12 -translate-x-1/2 items-center justify-center rounded-[var(--radius-full)] bg-[image:var(--gradient-brand)] text-primary-foreground shadow-floating-action">
              <Plus className="h-6 w-6" strokeWidth={2.5} />
            </span>
          </span>
        ) : (
          <Icon className="h-5 w-5" />
        )
        const labelEl = (
          <span className="text-[10px] font-medium leading-none mt-1 max-w-[64px] truncate">
            {t(item.shortLabel ?? item.label)}
          </span>
        )
        // Active-page indicator: a rounded blue (system primary) bar below the
        // label. Rendered (transparent) on every item, the primary CTA included,
        // so the slot height stays identical and every label shares one baseline.
        const indicatorEl = (
          <span
            className={cn(
              'mt-1 h-[3px] w-6 rounded-full',
              isActive && !item.primary ? 'bg-[hsl(var(--primary))]' : 'bg-transparent'
            )}
          />
        )
        if (item.modal) {
          return (
            <button
              key={item.href}
              type="button"
              data-tour={dataTour}
              aria-label={t(item.label)}
              className={itemClass}
              onClick={() => openModal(item.modal!)}
            >
              {iconEl}
              {labelEl}
              {indicatorEl}
            </button>
          )
        }

        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
            data-tour={dataTour}
            data-active={isActive || undefined}
            aria-current={isActive ? 'page' : undefined}
            aria-label={item.shortLabel ? `${t(item.shortLabel)} · ${t(item.label)}` : t(item.label)}
            className={itemClass}
          >
            {iconEl}
            {labelEl}
            {indicatorEl}
            <NavigationPending label={t('Loading...')} placement="screen" />
          </Link>
        )
      })}

      {overflowItems.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-tour="more-menu"
              aria-label={t('More')}
              className="flex flex-1 basis-0 min-h-[44px] min-w-[44px] flex-col items-center justify-center px-3 py-2 text-muted-foreground transition-colors duration-150 hover:text-foreground"
            >
              <MoreHorizontal className="h-5 w-5" />
              <span className="text-[10px] font-medium leading-none mt-1">{t('More')}</span>
              {/* Reserve the indicator slot so the icon aligns with the bar items */}
              <span className="mt-1 h-[3px] w-6 rounded-full bg-transparent" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" sideOffset={8} className="mb-1 min-w-[10rem]">
            {overflowItems.map((item) => {
              const Icon = item.icon
              return (
                <DropdownMenuItem key={item.href} asChild className="cursor-pointer gap-2">
                  <Link href={item.href} prefetch={false}>
                    <Icon className="h-4 w-4" />
                    {t(item.label)}
                    <NavigationPending label={t('Loading...')} placement="screen" />
                  </Link>
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  )
}
