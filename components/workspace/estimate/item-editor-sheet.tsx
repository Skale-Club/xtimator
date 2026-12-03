'use client'

import { useEffect, useRef, useState, type JSX } from 'react'
import { ChevronDown, Copy, Minus, Plus, Trash2 } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'
import { SheetGrabber } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import { MoneyInput } from '@/components/ui/money-input'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { DEFAULT_CURRENCY_CODE, formatMoney } from '@/lib/money/currency'
import type { DocumentItem } from '@/lib/estimate/document/model'
import type { PriceBookItem } from '@/lib/queries/price-book'
import { useTranslation } from '@/lib/i18n/use-translation'
import { EditPencil } from './edit-pencil'
import { PriceBookCombobox } from './price-book-combobox'
import { DEFAULT_UNIT_OPTIONS } from './item-card-mobile'

export type ItemEditorField =
  | 'description'
  | 'quantity'
  | 'unit'
  | 'unit_price'
  | 'discount'
  | 'taxable'

interface ItemEditorSheetProps {
  /** The item being edited; null closes the sheet. */
  item: DocumentItem | null
  /** True right after "Add item": the title says "New item" and the
   *  description field takes focus. */
  isNew?: boolean
  /** Stable identity of the open item across saves. Item ids change when an
   *  autosave maps a temp- id to its server uuid, so the caller passes the
   *  item's position instead; keying by id would remount mid-typing. */
  editorKey?: string
  /** 'bottom' on phones; 'right' as the desktop Details drawer. */
  side?: 'bottom' | 'right'
  onClose: () => void
  onUpdate: (field: ItemEditorField, value: string | number | boolean | null) => void
  onSelectPriceBookItem?: (item: PriceBookItem) => void
  onDelete: () => void
  onDuplicate: () => void
  /** New items only: keep this line and open a fresh one in the same section,
   *  for entering several lines in a row. */
  onAddAnother?: () => void
  currencyCode?: string
  unitOptions?: string[]
  priceBookItems?: PriceBookItem[]
}

/** How many unit options show as one-tap chips; the rest sit under "Other". */
const UNIT_CHIP_COUNT = 5

const FIELD_LABEL = 'text-xs font-medium uppercase tracking-wide text-muted-foreground'
const FIELD_BOX =
  'rounded-lg border border-border bg-background px-3 py-2 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15'

/**
 * Mobile line-item editor: a bottom sheet that edits ONE item with full-size,
 * thumb-friendly controls (quantity stepper, unit chips, currency keypad), the
 * live line total, rarely used fields under "More options", and Delete /
 * Duplicate in the footer. Every change dispatches immediately (the editor
 * autosaves as before); "Done" only closes.
 */
export function ItemEditorSheet({
  item,
  isNew = false,
  editorKey,
  side = 'bottom',
  onClose,
  onUpdate,
  onSelectPriceBookItem,
  onDelete,
  onDuplicate,
  onAddAnother,
  currencyCode = DEFAULT_CURRENCY_CODE,
  unitOptions,
  priceBookItems = [],
}: ItemEditorSheetProps): JSX.Element {
  const { t } = useTranslation()
  // Radix retains the surface during its exit. Keep its last item and stable
  // editor identity too, so dismissing never collapses into an empty shell.
  const [lastEditor, setLastEditor] = useState({ item, editorKey, isNew })
  if (item && (lastEditor.item !== item || lastEditor.editorKey !== editorKey || lastEditor.isNew !== isNew)) {
    setLastEditor({ item, editorKey, isNew })
  }
  const visibleEditor = item ? { item, editorKey, isNew } : lastEditor

  return (
    <Sheet open={item !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent
        side={side}
        showCloseButton={false}
        data-testid="item-editor-sheet"
        className={
          side === 'bottom'
            // Same cap as every bottom sheet (the drag can pull it up to 92dvh)
            // and a solid surface: resizing a backdrop-blurred sheet every
            // frame stutters on phones.
            ? 'max-h-[92dvh] gap-0 overflow-y-auto bg-background p-0 backdrop-blur-none'
            : 'w-full gap-0 overflow-y-auto p-0 sm:max-w-md'
        }
        onOpenAutoFocus={(event) => {
          // A new item opens with its description focused; an existing one
          // must not pop the keyboard over the fields.
          event.preventDefault()
          if (!isNew) return
          ;(event.currentTarget as HTMLElement | null)
            ?.querySelector<HTMLElement>('[data-item-description] textarea, [data-item-description] input')
            ?.focus()
        }}
      >
        {visibleEditor.item && (
          <ItemEditorBody
            // Remount per item so local UI state (More options, Other unit)
            // never leaks from one item to the next (see editorKey).
            key={visibleEditor.editorKey ?? visibleEditor.item.id}
            item={visibleEditor.item}
            isNew={visibleEditor.isNew}
            onClose={onClose}
            onUpdate={onUpdate}
            onSelectPriceBookItem={onSelectPriceBookItem}
            onDelete={onDelete}
            onDuplicate={onDuplicate}
            onAddAnother={onAddAnother}
            side={side}
            currencyCode={currencyCode}
            unitOptions={unitOptions ?? DEFAULT_UNIT_OPTIONS}
            priceBookItems={priceBookItems}
            t={t}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function ItemEditorBody({
  item,
  isNew,
  onClose,
  onUpdate,
  onSelectPriceBookItem,
  onDelete,
  onDuplicate,
  onAddAnother,
  side,
  currencyCode,
  unitOptions,
  priceBookItems,
  t,
}: Omit<ItemEditorSheetProps, 'item' | 'unitOptions' | 'currencyCode' | 'priceBookItems' | 'editorKey'> & {
  item: DocumentItem
  currencyCode: string
  unitOptions: string[]
  priceBookItems: PriceBookItem[]
  t: (s: string) => string
}): JSX.Element {
  const hasDiscount = (item.discount ?? 0) !== 0
  const notTaxed = item.taxable === false
  // More options opens by itself when the item already uses one of them.
  const [moreOpen, setMoreOpen] = useState(hasDiscount || notTaxed)

  const chipUnits = unitOptions.slice(0, UNIT_CHIP_COUNT)
  const unitIsChip = item.unit !== null && chipUnits.includes(item.unit)
  const [otherUnitOpen, setOtherUnitOpen] = useState(item.unit !== null && !unitIsChip)
  // The current unit always has a chip, even when it is a custom one.
  const chips = item.unit && !unitIsChip && !otherUnitOpen ? [...chipUnits, item.unit] : chipUnits

  // "Add another" swaps in a new line while the sheet stays open (the body
  // remounts per item, see editorKey); focus its description so typing goes
  // on. The first open is handled by onOpenAutoFocus. The short delay lets
  // the dialog's focus scope settle after the clicked button re-renders.
  const descriptionRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!isNew) return
    const timer = setTimeout(() => {
      const field = descriptionRef.current?.querySelector<HTMLElement>('textarea, input')
      if (field && document.activeElement !== field) field.focus()
    }, 50)
    return () => clearTimeout(timer)
    // Mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const quantity = Number.isFinite(item.quantity) ? item.quantity : 0
  function stepQuantity(delta: number) {
    const next = Math.max(0, Math.round((quantity + delta) * 10000) / 10000)
    onUpdate('quantity', next)
  }

  return (
    <div className="flex flex-col">
      {/* Header: grabber, title, Done */}
      <div
        data-sheet-drag={side === 'bottom' ? '' : undefined}
        className={cn(
          'sticky top-0 z-10 px-4 pb-3',
          side === 'bottom' ? 'touch-none bg-background pt-0' : 'bg-[var(--glass-bg-strong)] pt-4',
        )}
      >
        {/* Drag the handle or this header down to close (phones). */}
        {side === 'bottom' && <SheetGrabber alwaysVisible className="mb-1" />}
        <div className="flex items-center justify-between gap-3">
          <SheetTitle className="text-base">{isNew ? t('New item') : t('Edit item')}</SheetTitle>
          <Button size="sm" onClick={onClose} className="rounded-full px-4">
            {t('Done')}
          </Button>
        </div>
        <SheetDescription className="sr-only">
          {t('Changes are saved automatically.')}
        </SheetDescription>
      </div>

      <div className="flex flex-col gap-4 px-4 pb-4">
        {/* Description, with price book search */}
        <div className="flex flex-col gap-1.5">
          <span className={FIELD_LABEL}>{t('Description')}</span>
          <div ref={descriptionRef} className={cn(FIELD_BOX, 'flex min-w-0 items-start gap-1.5 [&>*:last-child]:min-w-0 [&>*:last-child]:flex-1')} data-item-description>
            <EditPencil className="mt-1.5" />
            <PriceBookCombobox
              value={item.description}
              onChange={(next) => onUpdate('description', next)}
              onSelectPriceBookItem={(pb) => onSelectPriceBookItem?.(pb)}
              items={priceBookItems}
              currencyCode={currencyCode}
              placeholder={t('What is the work?')}
              aria-label={t('Description')}
              multiline
              className="w-full min-w-0 resize-none bg-transparent text-base outline-none [field-sizing:content] break-words"
              noMatchesLabel={t('No matches')}
            />
          </div>
        </div>

        {/* Quantity and unit price */}
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>{t('Quantity')}</span>
            <div className={cn(FIELD_BOX, 'flex min-w-0 items-center px-1 py-1')}>
              <button
                type="button"
                onClick={() => stepQuantity(-1)}
                disabled={quantity <= 0}
                aria-label={t('Decrease quantity')}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-primary transition-colors hover:bg-muted disabled:opacity-30"
              >
                <Minus className="h-4 w-4" />
              </button>
              <EditPencil />
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                value={item.quantity}
                onChange={(e) => onUpdate('quantity', parseFloat(e.target.value) || 0)}
                aria-label={t('Quantity')}
                className="min-w-0 flex-1 bg-transparent text-center text-base tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <button
                type="button"
                onClick={() => stepQuantity(1)}
                aria-label={t('Increase quantity')}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-primary transition-colors hover:bg-muted"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>{t('Unit price')}</span>
            <div className="flex min-w-0 items-center gap-1.5 [&>div]:min-w-0 [&>div]:flex-1">
              <EditPencil />
              <MoneyInput
                name="unit_price"
                value={item.unit_price}
                currencyCode={currencyCode}
                onValueChange={(value) => onUpdate('unit_price', value)}
                className="h-11 text-right text-base tabular-nums"
              />
            </div>
          </div>
        </div>

        {/* Unit: common units as chips, the rest under Other */}
        <div className="flex flex-col gap-1.5">
          <span className={FIELD_LABEL}>{t('Unit')}</span>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('Unit')}>
            <EditPencil className="mt-3" />
            {chips.map((u) => {
              const selected = item.unit === u && !otherUnitOpen
              return (
                <button
                  key={u}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setOtherUnitOpen(false)
                    onUpdate('unit', selected ? null : u)
                  }}
                  className={cn(
                    'min-h-9 rounded-full border px-3 text-sm transition-colors',
                    selected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border text-foreground hover:bg-muted',
                  )}
                >
                  {u}
                </button>
              )
            })}
            <button
              type="button"
              role="radio"
              aria-checked={otherUnitOpen}
              onClick={() => setOtherUnitOpen((open) => !open)}
              className={cn(
                'min-h-9 rounded-full border px-3 text-sm transition-colors',
                otherUnitOpen
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-dashed border-border text-muted-foreground hover:bg-muted',
              )}
            >
              {t('Other')}
            </button>
          </div>
          {otherUnitOpen && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-2">
                {unitOptions.slice(UNIT_CHIP_COUNT).map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => onUpdate('unit', u)}
                    className={cn(
                      'min-h-9 rounded-full border px-3 text-sm transition-colors',
                      item.unit === u
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border hover:bg-muted',
                    )}
                  >
                    {u}
                  </button>
                ))}
              </div>
              <div className={cn(FIELD_BOX, 'flex min-w-0 items-center gap-1.5')}>
                <EditPencil />
                <input
                  type="text"
                  value={item.unit ?? ''}
                  onChange={(e) => onUpdate('unit', e.target.value.trim() ? e.target.value : null)}
                  placeholder={t('Type a unit')}
                  aria-label={t('Custom unit')}
                  className="min-w-0 flex-1 text-base outline-none"
                />
              </div>
            </div>
          )}
        </div>

        {/* Live line total */}
        <div className="flex items-baseline justify-between border-t border-border pt-3">
          <span className="text-sm text-muted-foreground">{t('Item total')}</span>
          <span data-testid="item-editor-total" className="text-lg font-semibold tabular-nums">
            {formatMoney(item.total, currencyCode)}
          </span>
        </div>

        {/* More options: tax and line discount */}
        <div className="rounded-lg border border-border">
          <button
            type="button"
            onClick={() => setMoreOpen((open) => !open)}
            aria-expanded={moreOpen}
            className="flex w-full items-center justify-between px-3 py-3 text-sm font-medium"
          >
            {t('More options')}
            <ChevronDown className={cn('h-4 w-4 transition-transform', moreOpen && 'rotate-180')} />
          </button>
          {moreOpen && (
            <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
              <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
                <span>{t('Charge tax')}</span>
                <span className="flex items-center gap-1.5">
                  <EditPencil />
                  <Switch
                    checked={item.taxable ?? true}
                    onCheckedChange={(checked) => onUpdate('taxable', checked)}
                    aria-label={t('Charge tax')}
                  />
                </span>
              </label>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span>{t('Discount on this item')}</span>
                <div className="flex w-32 min-w-0 items-center gap-1.5 [&>div]:min-w-0 [&>div]:flex-1">
                  <EditPencil />
                  <MoneyInput
                    name="discount"
                    value={item.discount ?? 0}
                    currencyCode={currencyCode}
                    onValueChange={(value) => onUpdate('discount', value)}
                    className="h-10 text-right text-base tabular-nums"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="grid grid-cols-2 gap-3 pt-1 pb-[env(safe-area-inset-bottom,0px)]">
          <Button
            type="button"
            variant="outline"
            onClick={onDelete}
            className="h-11 gap-2 text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
          >
            <Trash2 className="h-4 w-4" />
            {t('Delete')}
          </Button>
          {isNew && onAddAnother ? (
            // A new line: the natural next step is the next line, not a copy.
            <Button
              type="button"
              variant="outline"
              onClick={onAddAnother}
              disabled={!item.description.trim()}
              className="h-11 gap-2"
            >
              <Plus className="h-4 w-4" />
              {t('Add another')}
            </Button>
          ) : (
            <Button type="button" variant="outline" onClick={onDuplicate} className="h-11 gap-2">
              <Copy className="h-4 w-4" />
              {t('Duplicate')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
