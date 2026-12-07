'use client'

import { documentLineDescription, minimumChargeLabel } from '@/lib/estimate/document/minimum-charge'
import { localizedNotice } from '@/lib/i18n/localized-notice'
import Image from 'next/image'
import { useState, useRef, useEffect, useTransition } from 'react'
import { EditPencil } from './edit-pencil'
import { toast } from 'sonner'
import { useTranslation } from '@/lib/i18n/use-translation'
import { AiPriceMark, RowReviewBar, UnpricedSlot } from './row-review-marks'
import { isUnpriced, needsPriceCheck } from '@/lib/estimate/review-state'
import {
  DndContext,
  closestCenter,
  type DragEndEvent,
  KeyboardSensor,
  MouseSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, ChevronUp, GripVertical, MoreVertical, Plus, RotateCcw, X } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { createClient } from '@/lib/supabase/client'
import { createStorage } from '@/lib/storage'
import { MoneyInput } from '@/components/ui/money-input'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Calendar } from '@/components/ui/calendar'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BottomSheetCloseButton, BottomSheetContent } from '@/components/ui/bottom-sheet'
import { useIsPhone } from '@/components/ui/use-is-phone'
import { useClientReady } from '@/hooks/use-client-ready'
import { formatMoney, getCurrencySymbol } from '@/lib/money/currency'
import { deriveDepositDisplay } from '@/lib/estimate/deposit-display'
import { isPercentageDiscount } from '@/lib/estimate/discount-display'
import { formatPhoneForDisplay } from '@/lib/phone/format'
import { CompanyContactLinks } from '@/components/estimate/company-contact-links'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { ensureReadableOnWhite, readableTextColor } from '@/lib/color/contrast'
import { ClientPicker } from '@/components/clients/client-picker'
import {
  resolvePresentationSettings,
  isSectionVisible,
  type PresentationSettings,
} from '@/lib/estimate/presentation-settings'
import { LABELS as DOC_LABELS } from '@/lib/estimate/document/labels'
import { formatAddress, formatDate, formatPercent, formatProjectType } from '@/lib/estimate/document/format'
import { useAppLanguage } from '@/lib/i18n/language-context'
import { LETTER_HEIGHT_PX, PAPER_SWITCH_CLASS, cardTintFill } from '@/lib/estimate/document/tokens'
import type {
  DocumentCompany,
  CompanyDefaults,
  DocumentClient,
  DocumentItem,
  DocumentSection,
  DocumentPhoto,
  EstimateDocumentData,
} from '@/lib/estimate/document/model'
import { ItemSummaryRow } from './item-card-mobile'
import { displayUnit } from '@/lib/estimate/document/units'
import { ItemEditorSheet } from './item-editor-sheet'
import { PriceBookCombobox } from './price-book-combobox'
import type { EditorItem, EstimateAction } from './use-estimate-reducer'
import type { EstimateLanguage } from '@/lib/i18n/resolve-estimate-language'
import type { PriceBookItem } from '@/lib/queries/price-book'

interface DocLabels {
  estimate: string
  project: string
  billTo: string
  summary: string
  description: string
  qty: string
  unit: string
  unitPrice: string
  lineDiscount: string
  taxable: string
  total: string
  sectionSubtotal: string
  subtotal: string
  discount: string
  discountNone: string
  discountPct: string
  discountFixed: string
  deposit: string
  depositRequired: string
  depositNone: string
  depositPct: string
  depositAmount: string
  balanceDue: string
  payment: string
  tax: string
  grandTotal: string
  paymentTerms: string
  timeline: string
  warranty: string
  notes: string
  date: string
  estimateNum: string
  noClient: string
  addItem: string
  addSection: string
  addDetails: string
  summaryPlaceholder: string
  termsPlaceholder: string
  searchPriceBook: string
  noMatches: string
  customized: string
  usingDefault: string
  resetToDefault: string
  photos: string
  addDiscount: string
  removeDiscount: string
  deleteLine: string
  deleteSection: string
  rowActions: string
  sectionActions: string
}

const UNIT_OPTIONS_BY_LANG: Record<EstimateLanguage, string[]> = {
  en: ['each', 'hour', 'day', 'sq ft', 'linear ft', 'cubic yd', 'gallon', 'lb', 'ton', 'lot'],
  pt: ['unidade', 'hora', 'dia', 'm²', 'm', 'm³', 'litro', 'kg', 'tonelada', 'lote'],
  es: ['unidad', 'hora', 'día', 'm²', 'm', 'm³', 'litro', 'kg', 'tonelada', 'lote'],
}

/** Returns the language unit list, prepending the current value if it's not in the list. */
export function resolveUnitOptions(lang: EstimateLanguage, currentValue: string | null): string[] {
  const base = UNIT_OPTIONS_BY_LANG[lang] ?? UNIT_OPTIONS_BY_LANG.en
  if (currentValue && !base.includes(currentValue)) return [currentValue, ...base]
  return base
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

// Re-export (not just import) so the 13 existing external import sites of
// these names from '@/components/workspace/estimate/estimate-document'
// keep resolving unchanged.
export type {
  DocumentCompany,
  CompanyDefaults,
  DocumentClient,
  DocumentItem,
  DocumentSection,
  DocumentPhoto,
  EstimateDocumentData,
}

interface EstimateDocumentProps {
  mode: 'view' | 'edit'
  data: EstimateDocumentData
  /** Full company header — required in view/share mode, omit in edit mode */
  company?: DocumentCompany
  /** Override brand color (used in edit mode when company object isn't available) */
  brandColor?: string
  /** R4 — company defaults for the override-vs-default indicator (edit mode only) */
  companyDefaults?: CompanyDefaults
  client: DocumentClient | null
  projectName: string
  projectType: string | null
  language?: EstimateLanguage | null
  estimateVersion: number
  /** Per-company sequential identifier, used as the default displayed estimate number when no override is set. */
  estimateSeq?: number
  estimateCreatedAt: string
  /** Required when mode="edit" */
  dispatch?: React.Dispatch<EstimateAction>
  /** edit mode: locks fields when consolidated or old version */
  isReadOnly?: boolean
  /** Enables inline project-name editing and "No client linked" click-to-link */
  projectId?: string
  onRenameProject?: (name: string) => Promise<void>
  /** Quick-260525-qbc: price book for description autocomplete (defaults to []) */
  priceBookItems?: PriceBookItem[]
  /** Edit mode only — renders a remove "x" on each attached-photo thumbnail. Never passed in view/share mode. */
  onDetachPhoto?: (photoId: string) => void
  /** Phase 185 (PGMODE-02/03) — rendered ONLY when provided. The editor's TWO
   *  call sites (full-width AND paginated) always pass both; the public share
   *  webview (components/share/estimate-view.tsx) passes NEITHER and stays
   *  byte-compatible (PGMODE-05 — a dedicated test proves this explicitly). */
  preparedBy?: string | null
  companyTerms?: { enabled: boolean; text: string | null } | null
}

// Common class string for inline editable fields (looks like plain text, activates on focus/hover)
const INLINE_INPUT_CLS =
  'w-full bg-transparent text-base p-1 focus:outline-none focus:bg-muted/30 focus:rounded-sm hover:bg-muted/20 hover:rounded-sm transition-colors'
// Edit-table cells (width view). Every editable cell is the same 32px field:
// invisible at rest, a hairline border while the row is hovered (so it reads
// as editable without boxing the whole table), primary border while focused.
// Insets are fixed so values line up under their headers:
//   cell px-1 (4px) + field border (1px) + field px-2 (8px) = 13px → EDIT_TH_PX.
//   Description: cell pl-0 + border 1px + px-[3px] = 4px → text at the 40px rail.
const EDIT_FIELD_CLS =
  'h-8 w-full rounded-md border border-transparent bg-transparent px-2 text-base tabular-nums outline-none transition-colors group-hover:border-border hover:border-zinc-300 focus:border-primary focus:ring-2 focus:ring-primary/15 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15'
// Fields size to their text where the browser supports field-sizing, so the
// trailing edit pencil sits right after the content, not at the far edge.
const EDIT_DESC_FIELD_CLS =
  '[field-sizing:content] supports-[field-sizing:content]:w-auto supports-[field-sizing:content]:min-w-[8ch] min-h-8 w-full rounded-md border border-transparent bg-transparent px-[3px] py-[3px] text-base leading-6 outline-none transition-colors group-hover:border-border hover:border-zinc-300 focus:border-primary focus:ring-2 focus:ring-primary/15 break-words'
const EDIT_CELL = 'py-1.5 px-1 align-middle'
const EDIT_TH_PX = 'px-[13px]'
const INLINE_TEXTAREA_CLS =
  'w-[calc(100%+0.5rem)] -mx-1 bg-transparent text-base text-muted-foreground whitespace-pre-line resize-none leading-relaxed p-1 focus:outline-none focus:bg-muted/30 focus:rounded-sm hover:bg-muted/20 hover:rounded-sm transition-colors'

// Section-scoped horizontal padding — every doc surface below the ESTIMATE
// title band aligns to `px-6 sm:px-10` (Phase 162-03 3a alignment pass,
// DOCUX-05). Applied to:
//   - DocumentSectionBlock section header bar
//   - Read-only mobile stacked row
//   - Section subtotal footer
//   - Add-item row
//   - Info grid, DocumentTotals, Add-section row, Terms, Attached Photos
//     already use this literal string via px-6 sm:px-10; SECTION_PX is
//     the future-proof extraction so any drift is one-line-fixable.
//   - The company header (it drifted at p-4 sm:p-6, putting the company
//     name 16px left of every label under it).
//   - The item tables: the zebra/head BANDS stay full-bleed (same width as
//     the solid section-header bar), but the outer cells carry the gutter
//     (pl-6 sm:pl-10 / pr-6 sm:pr-10) so the Description text starts and
//     the Total text ends on this same rail as the section title above and
//     the section subtotal + grand total below.
const SECTION_PX = 'px-6 sm:px-10'

// ---------------------------------------------------------------------------
// DatePopover — inline-styled date trigger that opens a calendar popover
// ---------------------------------------------------------------------------

export function DatePopover({
  value,
  onChange,
  lang,
}: {
  value: string
  onChange: (iso: string | null) => void
  lang: EstimateLanguage
}) {
  const [open, setOpen] = useState(false)
  const isPhone = useIsPhone()
  const { t } = useTranslation()
  const parsed = value ? new Date(`${value}T00:00:00`) : undefined

  const trigger = (
    <button
      type="button"
      onClick={isPhone ? () => setOpen(true) : undefined}
      className="inline-flex items-center gap-1.5 text-base text-foreground bg-transparent border-b border-transparent hover:border-border focus:border-primary focus:outline-none transition-colors tabular-nums"
    >
      <EditPencil />
      {parsed ? formatDate(value, lang) : '—'}
    </button>
  )

  const calendar = (
    <Calendar
      mode="single"
      selected={parsed}
      defaultMonth={parsed}
      captionLayout="dropdown"
      onSelect={(d) => {
        if (d) {
          const yyyy = d.getFullYear()
          const mm = String(d.getMonth() + 1).padStart(2, '0')
          const dd = String(d.getDate()).padStart(2, '0')
          onChange(`${yyyy}-${mm}-${dd}`)
        } else {
          onChange(null)
        }
        setOpen(false)
      }}
    />
  )

  // Phones: the calendar opens as the app's bottom sheet.
  if (isPhone) {
    return (
      <>
        {trigger}
        <Dialog open={open} onOpenChange={setOpen}>
          <BottomSheetContent data-testid="estimate-date-sheet">
            <DialogHeader
              data-sheet-drag=""
              className="flex shrink-0 touch-none flex-row items-center justify-between gap-3 pl-5 pr-3 pt-1 pb-1 text-left"
            >
              <DialogTitle className="text-[19px] leading-tight font-semibold tracking-tight">
                {t('Estimate date')}
              </DialogTitle>
              <BottomSheetCloseButton label={t('Close')} />
              <DialogDescription className="sr-only">{t('Pick the date shown on this estimate.')}</DialogDescription>
            </DialogHeader>
            <div className="flex min-h-0 flex-1 justify-center overflow-y-auto overscroll-contain px-3 py-4">
              {calendar}
            </div>
          </BottomSheetContent>
        </Dialog>
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto p-0 rounded-xl border shadow-xl"
      >
        {calendar}
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------------------
// SortableDocumentItemRow — edit mode only, must live inside DndContext
// ---------------------------------------------------------------------------

function SortableDocumentItemRow({
  item,
  sectionId,
  dispatch,
  currencyCode,
  lang,
  priceBookItems,
  L,
  showDiscountCol,
  isDiscountDraft,
  onAddDiscountDraft,
  onRemoveDiscountDraft,
  showTaxCol,
  onEnterNext,
  onDuplicate,
  onOpenDetails,
}: {
  item: DocumentItem
  sectionId: string
  dispatch: React.Dispatch<EstimateAction>
  currencyCode: string
  lang: EstimateLanguage
  priceBookItems: PriceBookItem[]
  L: DocLabels
  /** Whether the Disc. column currently renders (mirrors DocumentSectionBlock's
   *  showDiscountCol so th/td counts always match). */
  showDiscountCol: boolean
  /** Tax column: only when the estimate charges tax (see DocumentSectionBlock). */
  showTaxCol: boolean
  /** Enter in qty / price / discount: go to the next line's description,
   *  adding a line after the last one. */
  onEnterNext: () => void
  onDuplicate: () => void
  /** Opens the shared item editor as a side drawer (rarely used fields). */
  onOpenDetails?: () => void
  /** Whether this row's id is in the section's discountDraftIds set — reveals
   *  the Disc. column even while the value is still 0. */
  isDiscountDraft: boolean
  onAddDiscountDraft: (itemId: string) => void
  onRemoveDiscountDraft: (itemId: string) => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id })
  const { t: tUi } = useTranslation()
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  const showAddDiscount = (item.discount ?? 0) === 0 && !isDiscountDraft
  const showRemoveDiscount = (item.discount ?? 0) !== 0 || isDiscountDraft
  // Review marks (owner's EDIT row only): an empty price gets the amber bar and
  // the "+ Add price" slot; an AI price the owner has not confirmed gets a sparkle.
  const unpriced = isUnpriced(item)
  const aiCheck = needsPriceCheck(item)
  const priceCellRef = useRef<HTMLTableCellElement>(null)
  // The empty price shows the slot until the owner taps it; the tap swaps in the
  // normal price field and focuses it.
  const [editingPrice, setEditingPrice] = useState(false)
  const focusPrice = () => {
    const input = priceCellRef.current?.querySelector<HTMLInputElement>('input')
    input?.focus()
    input?.select()
  }
  useEffect(() => {
    if (editingPrice) focusPrice()
  }, [editingPrice])

  return (
    <tr
      ref={setNodeRef}
      style={style}
      data-page-block-id={`${sectionId}-rows-${item.id}`}
      data-item-id={item.id}
      className="border-b border-border/50 group even:bg-muted/40"
      onKeyDown={(e) => {
        // Enter in a number field (qty, price, discount) moves on to the next
        // line, like a spreadsheet. The description field keeps its own Enter.
        const target = e.target as HTMLElement
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          target instanceof HTMLInputElement &&
          target.inputMode !== '' &&
          !target.closest('[data-desc-cell]')
        ) {
          e.preventDefault()
          target.blur()
          onEnterNext()
        }
      }}
    >
      {/* drag handle + row-actions kebab — the shared edit gutter: handle at
          4px, ⋮ at 20px, text from 40px (= the document's sm:px-10 margin).
          The section header and "Add item" use the same columns. */}
      <td className="py-1.5 pl-1 pr-0 w-9 align-middle relative">
        {unpriced && <RowReviewBar />}
        {/* Handle and menu show on row hover (mouse) or keyboard focus; on
            touch screens, which cannot hover, they stay visible. */}
        <div className="flex items-center gap-0.5 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
          <button
            ref={setActivatorNodeRef}
            type="button"
            className="cursor-grab inline-flex items-center text-muted-foreground/30 group-hover:text-muted-foreground/60"
            {...attributes}
            {...listeners}
            aria-label={tUi('Reorder item')}
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={L.rowActions}
                className="inline-flex items-center transition-colors text-muted-foreground/50 hover:text-muted-foreground"
              >
                <MoreVertical className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {showAddDiscount && (
                <DropdownMenuItem onClick={() => onAddDiscountDraft(item.id)}>
                  {L.addDiscount}
                </DropdownMenuItem>
              )}
              {showRemoveDiscount && (
                <DropdownMenuItem
                  onClick={() => {
                    dispatch({
                      type: 'UPDATE_ITEM',
                      sectionId,
                      itemId: item.id,
                      field: 'discount',
                      value: 0,
                    })
                    onRemoveDiscountDraft(item.id)
                  }}
                >
                  {L.removeDiscount}
                </DropdownMenuItem>
              )}
              {onOpenDetails && (
                <DropdownMenuItem onClick={onOpenDetails}>{tUi('Details')}</DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onDuplicate}>{tUi('Duplicate')}</DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onClick={() =>
                  dispatch({ type: 'REMOVE_ITEM', sectionId, itemId: item.id })
                }
              >
                {L.deleteLine}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </td>
      {/* The pencil starts on the description rail. */}
      <td data-desc-cell className="py-1.5 pl-0 pr-1 align-middle">
        <div className="flex min-w-0 items-start gap-1.5 [&>*:last-child]:min-w-0 [&>*:last-child]:flex-1 supports-[field-sizing:content]:[&>*:last-child]:flex-initial">
          <EditPencil className="mt-2.5" />
          <PriceBookCombobox
            // Wraps and grows instead of cutting a long description at one line.
            multiline
            value={item.description}
            onChange={(next) =>
              dispatch({
                type: 'UPDATE_ITEM',
                sectionId,
                itemId: item.id,
                field: 'description',
                value: next,
              })
            }
            onSelectPriceBookItem={(pb) =>
              dispatch({
                type: 'APPLY_PRICE_BOOK_ITEM',
                sectionId,
                itemId: item.id,
                item: pb,
              })
            }
            items={priceBookItems}
            currencyCode={currencyCode}
            placeholder={tUi('Item description')}
            className={EDIT_DESC_FIELD_CLS}
            noMatchesLabel={L.noMatches}
          />
        </div>
        {minimumChargeLabel(item, lang) && <small className="block">{minimumChargeLabel(item, lang)}</small>}
      </td>
      {/* Reserve space for the pencil without reducing the five-digit input. */}
      <td className={`${EDIT_CELL} w-24`}>
        <div className="flex items-center justify-center gap-1">
          <EditPencil />
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            aria-label={L.qty}
            value={item.quantity}
            onChange={(e) =>
              dispatch({
                type: 'UPDATE_ITEM',
                sectionId,
                itemId: item.id,
                field: 'quantity',
                value: parseFloat(e.target.value) || 0,
              })
            }
            // No browser spin buttons: in the 4rem column they ate the width and
            // cut "146.5" down to "14" on desktop.
            className={`${EDIT_FIELD_CLS} min-w-0 text-center [field-sizing:content] supports-[field-sizing:content]:w-auto supports-[field-sizing:content]:min-w-[3ch] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
          />
        </div>
      </td>
      {/* unit */}
      <td className={`${EDIT_CELL} w-24`}>
        <Select
          value={item.unit ?? ''}
          onValueChange={(value) =>
            dispatch({
              type: 'UPDATE_ITEM',
              sectionId,
              itemId: item.id,
              field: 'unit',
              value: value || null,
            })
          }
        >
          {/* Centred under its centred header; the chevron stays quiet. */}
          <SelectTrigger aria-label={L.unit} className={`${EDIT_FIELD_CLS} data-[size=default]:h-8 justify-center gap-1 shadow-none [&>svg:last-child]:opacity-40`}>
            <EditPencil />
            <SelectValue placeholder="—" />
          </SelectTrigger>
          <SelectContent>
            {resolveUnitOptions(lang, item.unit).map((u) => (
              <SelectItem key={u} value={u}>{u}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </td>
      {/* unit price */}
      <td ref={priceCellRef} className={`${EDIT_CELL} w-32`}>
        <div className="flex items-center justify-end gap-1.5">
          {aiCheck && (
            <AiPriceMark
              variant="popover"
              description={item.description}
              price={item.unit_price}
              currencyCode={currencyCode}
              onConfirm={() => dispatch({ type: 'CONFIRM_ITEM_PRICE', sectionId, itemId: item.id })}
              onAdjust={focusPrice}
            />
          )}
          <EditPencil />
          {unpriced && !editingPrice ? (
            <UnpricedSlot onClick={() => setEditingPrice(true)} />
          ) : (
            <MoneyInput
              symbolPlacement="beside"
              value={item.unit_price}
              currencyCode={currencyCode}
              onBlur={() => setEditingPrice(false)}
              onValueChange={(value) =>
                dispatch({
                  type: 'UPDATE_ITEM',
                  sectionId,
                  itemId: item.id,
                  field: 'unit_price',
                  value,
                })
              }
              className={`${EDIT_FIELD_CLS} min-w-0`}
            />
          )}
        </div>
      </td>
      {/* line discount + taxable — Disc. is hidden until the row has (or is
          drafting) a discount (see DocumentSectionBlock's showDiscountCol). */}
      {showDiscountCol && (
        <td className={`${EDIT_CELL} w-28`}>
          <div className="flex min-w-0 items-center justify-end gap-1">
            <EditPencil />
            <MoneyInput
              symbolPlacement="beside"
              value={item.discount ?? 0}
              currencyCode={currencyCode}
              onValueChange={(value) =>
                dispatch({
                  type: 'UPDATE_ITEM',
                  sectionId,
                  itemId: item.id,
                  field: 'discount',
                  value,
                })
              }
              className={`${EDIT_FIELD_CLS} min-w-0`}
            />
          </div>
        </td>
      )}
      {showTaxCol && (
      <td className={`${EDIT_CELL} w-14`}>
        {/* A 32px box like the fields, so the switch sits on the row's centre line. */}
        <div className="flex h-8 items-center justify-center gap-1">
          <EditPencil />
          <Switch
            checked={item.taxable ?? true}
            onCheckedChange={(checked) =>
              dispatch({
                type: 'UPDATE_ITEM',
                sectionId,
                itemId: item.id,
                field: 'taxable',
                value: checked,
              })
            }
            aria-label={L.taxable}
            className={PAPER_SWITCH_CLASS}
          />
        </div>
      </td>
      )}
      {/* total */}
      <td className="py-1.5 pl-1 pr-6 sm:pr-10 w-36 text-right text-base tabular-nums font-medium align-middle whitespace-nowrap">
        {formatMoney(item.total, currencyCode)}
      </td>
    </tr>
  )
}

// ---------------------------------------------------------------------------
// SortableItemSummaryRow — the narrow-document (@3xl/doc:hidden) item row: a read summary
// that opens the item editor sheet on tap and reorders on long press.
// ---------------------------------------------------------------------------

function SortableItemSummaryRow({
  item,
  currencyCode,
  onOpen,
  showTaxState,
  onConfirmPrice,
  lang,
}: {
  item: DocumentItem
  currencyCode: string
  onOpen: () => void
  showTaxState?: boolean
  onConfirmPrice: () => void
  lang: EstimateLanguage
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    position: 'relative' as const,
    zIndex: isDragging ? 10 : undefined,
  }

  return (
    <ItemSummaryRow
      item={item}
      currencyCode={currencyCode}
      onOpen={onOpen}
      showTaxState={showTaxState}
      reviewMarks
      onConfirmPrice={onConfirmPrice}
      lang={lang}
      dragProps={listeners}
      sortableRef={setNodeRef}
      style={style}
    />
  )
}

/** Opens the mobile item editor for one item of one section. */
type OpenItemEditor = (sectionId: string, itemId: string, isNew?: boolean) => void

/** A div in edit mode, nothing in view mode: the share page and the public
 *  DOM stay byte-identical while the editor can fold the document top. */
function EditOnlyWrapper({
  wrap,
  className,
  children,
}: {
  wrap: boolean
  className?: string
  children: React.ReactNode
}) {
  return wrap ? <div className={className}>{children}</div> : <>{children}</>
}

/** A document line as the reducer's item (Duplicate / Undo insert a copy). */
function toEditorItem(item: DocumentItem): EditorItem {
  return { ...item, sort_order: item.sort_order ?? 0, price_source: item.price_source ?? null }
}

/** Focus a desktop row's description once React has rendered it (a timer,
 *  not requestAnimationFrame, which stalls while the tab is in the background). */
function focusRowDescription(itemId: string) {
  setTimeout(() => {
    document
      .querySelector<HTMLElement>(
        `tr[data-item-id="${itemId}"] [data-desc-cell] textarea, tr[data-item-id="${itemId}"] [data-desc-cell] input`,
      )
      ?.focus()
  }, 30)
}

/** The item table needs about 768px of DOCUMENT width (Tailwind's @3xl
 *  container size): its fixed Qty/Unit/Price/Total columns take ~500px. Below
 *  that the section shows the summary list instead. This follows the paper's
 *  own width, not the window's, so a narrow window with the sidebar open no
 *  longer squeezes the description down to one word per line. */
const DOC_TABLE_MIN_WIDTH = 768

/** True when this element sits in a document too narrow for the item table. */
function isNarrowDocument(el: Element | null): boolean {
  const doc = el?.closest<HTMLElement>('[data-estimate-doc]')
  if (!doc) return isMobileViewport()
  return doc.clientWidth < DOC_TABLE_MIN_WIDTH
}

/** Below Tailwind's sm breakpoint the viewport is a phone. */
function isMobileViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return !window.matchMedia('(min-width: 640px)').matches
}

// ---------------------------------------------------------------------------
// DocumentSectionBlock
// ---------------------------------------------------------------------------

function DocumentSectionBlock({
  section,
  dispatch,
  isEditable,
  brandColor,
  brandOnFill,
  currencyCode,
  L,
  lang,
  dragHandleProps,
  priceBookItems = [],
  showSectionSubtotal = true,
  onOpenItem,
  showTaxCol = true,
}: {
  section: DocumentSection
  dispatch?: React.Dispatch<EstimateAction>
  isEditable: boolean
  brandColor: string
  brandOnFill: string
  currencyCode: string
  L: DocLabels
  lang: EstimateLanguage
  dragHandleProps?: React.ComponentPropsWithRef<'button'>
  priceBookItems?: PriceBookItem[]
  /** False in read-only view when this is the only visible section (its subtotal
   *  would just repeat the Subtotal row right below). Edit mode always shows it. */
  showSectionSubtotal?: boolean
  /** Edit mode, mobile: opens the item editor sheet (owned by EstimateDocument). */
  onOpenItem?: OpenItemEditor
  /** Edit mode, desktop: the Tax column renders only when the estimate charges tax. */
  showTaxCol?: boolean
}) {
  const { t } = useTranslation()
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // Mobile summary rows carry the drag listeners on the whole row, so only a
  // long press may start a drag (a swipe must keep scrolling the page, a tap
  // must open the editor). Mouse drags still work on a narrow desktop window.
  const mobileSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } })
  )

  const itemDndId = `dnd-items-${section.id}`

  // Disc. column visibility — hidden by default (most rows never carry a
  // line discount); a row's kebab "Add discount" reveals it via
  // discountDraftIds, and it stays revealed for any row whose discount is
  // already non-zero. Draft ids are filtered against current item ids so a
  // deleted row's draft entry can never keep the column open.
  const [discountDraftIds, setDiscountDraftIds] = useState<string[]>([])
  const validDiscountDraftIds = discountDraftIds.filter((id) =>
    section.items.some((i) => i.id === id)
  )
  const showDiscountCol =
    section.items.some((i) => (i.discount ?? 0) !== 0) || validDiscountDraftIds.length > 0

  function addDiscountDraft(itemId: string) {
    setDiscountDraftIds((ids) => (ids.includes(itemId) ? ids : [...ids, itemId]))
  }
  function removeDiscountDraft(itemId: string) {
    setDiscountDraftIds((ids) => ids.filter((id) => id !== itemId))
  }

  function handleEnterNext(index: number) {
    if (!dispatch) return
    const next = section.items[index + 1]
    if (next) {
      focusRowDescription(next.id)
      return
    }
    const itemId = 'temp-' + crypto.randomUUID()
    dispatch({ type: 'ADD_ITEM', sectionId: section.id, itemId })
    focusRowDescription(itemId)
  }

  function handleItemDragEnd(event: DragEndEvent) {
    if (!dispatch) return
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIdx = section.items.findIndex((i) => i.id === active.id)
    const newIdx = section.items.findIndex((i) => i.id === over.id)
    if (oldIdx === -1 || newIdx === -1) return
    const reordered = arrayMove(
      section.items.map((i) => i.id),
      oldIdx,
      newIdx
    )
    dispatch({ type: 'REORDER_ITEMS', sectionId: section.id, itemIds: reordered })
  }

  return (
    <div>
      {/* Section header bar */}
      <div
        data-page-block-id={`${section.id}-header`}
        // Edit mode on sm+: the same gutter as the item rows (handle 4px,
        // ⋮ 20px, title text 40px). Phones keep handle · title · ⋮ in a row.
        // Phones: the handle sits INSIDE the 24px gutter (absolute), so the title
        // text starts on the same 24px rail as every item, label and total.
        className={`flex items-center py-2 group/header ${isEditable ? 'relative pl-6 pr-6 sm:pl-1 sm:pr-10' : SECTION_PX}`}
        style={{ backgroundColor: brandColor, ...(isEditable && { color: brandOnFill }) }}
      >
        {isEditable && (
          <button
            type="button"
            className="order-1 cursor-grab text-white/40 group-hover/header:text-white/70 flex-shrink-0 transition-colors absolute inset-y-0 left-0 flex w-6 items-center justify-center touch-none sm:static sm:w-auto sm:touch-auto"
            {...dragHandleProps}
            aria-label={t('Reorder section')}
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        {/* After the title (order-4), not before it: the title keeps its rail. */}
        {isEditable && dispatch && <EditPencil className="order-4 ml-1 mr-1" />}
        {isEditable && dispatch ? (
          // Wrapping, auto-growing single-paragraph field (field-sizing-content): a long
          // section title is fully visible on a phone instead of cut off at one line.
          <textarea
            rows={1}
            aria-label={t('Section title')}
            value={section.title}
            onChange={(e) =>
              dispatch({
                type: 'UPDATE_SECTION_TITLE',
                sectionId: section.id,
                title: e.target.value.replace(/\n/g, ' '),
              })
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
            style={{ color: brandOnFill }}
            className="order-3 -ml-1 sm:ml-0.5 flex-1 supports-[field-sizing:content]:flex-initial bg-transparent font-semibold text-base tracking-wide focus:outline-none placeholder:text-white/50 focus:bg-white/10 rounded px-1 min-w-0 resize-none [field-sizing:content] break-words"
          />
        ) : (
          <span className="flex-1 min-w-0 break-words font-semibold text-base tracking-wide select-none" style={{ color: brandOnFill }}>{section.title}</span>
        )}

        {isEditable && dispatch && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={L.sectionActions}
                style={{ color: brandOnFill }}
                className="order-5 ml-auto -mr-1 p-1 sm:order-2 sm:ml-0.5 sm:mr-0 sm:p-0 flex-shrink-0 transition-opacity opacity-60 hover:opacity-100"
              >
                <MoreVertical className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                variant="destructive"
                onClick={() =>
                  dispatch({ type: 'REMOVE_SECTION', sectionId: section.id })
                }
              >
                {L.deleteSection}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {/* Narrow document (phones, or a narrow window with the sidebar open): a
          read list of item summaries. Tap opens the item editor sheet; long
          press reorders (own DndContext so the hidden table never shares
          droppable ids with it). */}
      <div className="@3xl/doc:hidden">
        {isEditable && dispatch ? (
          <DndContext
            id={`${itemDndId}-mobile`}
            sensors={mobileSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleItemDragEnd}
          >
            <SortableContext
              items={section.items.map((i) => i.id)}
              strategy={verticalListSortingStrategy}
            >
              {section.items.map((item) => (
                <SortableItemSummaryRow
                  key={item.id}
                  item={item}
                  currencyCode={currencyCode}
                  onOpen={() => onOpenItem?.(section.id, item.id)}
                  showTaxState={showTaxCol}
                  lang={lang}
                  onConfirmPrice={() =>
                    dispatch({ type: 'CONFIRM_ITEM_PRICE', sectionId: section.id, itemId: item.id })
                  }
                />
              ))}
            </SortableContext>
          </DndContext>
        ) : (
          section.items.map((item) => (
            <div
              key={item.id}
              data-track-section={`item:${item.id}`}
              className="px-4 py-2.5 mx-6 my-1.5 rounded-lg border border-border/40"
            >
              <p className="text-base font-medium">{documentLineDescription(item, lang)}</p>
              <div className="flex justify-between text-sm text-muted-foreground mt-0.5">
                <span>
                  {item.quantity} {displayUnit(item.unit, lang, item.quantity)} ×{' '}
                  {formatMoney(item.unit_price, currencyCode)}
                </span>
                <span className="font-semibold text-foreground tabular-nums">
                  {formatMoney(item.total, currencyCode)}
                </span>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Wide document: table (see DOC_TABLE_MIN_WIDTH) */}
      <div className="hidden @3xl/doc:block overflow-x-auto">
        {isEditable && dispatch ? (
          <DndContext
            id={itemDndId}
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleItemDragEnd}
          >
            <SortableContext
              items={section.items.map((i) => i.id)}
              strategy={verticalListSortingStrategy}
            >
              <table className="w-full">
                <thead>
                  {/* Same size as the read-only header (text-xs); each label sits
                      exactly over its column's values (see EDIT_TH_PX). */}
                  <tr className="bg-muted/50 text-xs text-muted-foreground border-b border-border/50 select-none">
                    <th className="py-2 p-0 w-9" />
                    <th className="py-2 pl-1 pr-2 text-left font-medium">{L.description}</th>
                    <th className="py-2 px-1 w-24 text-center font-medium">{L.qty}</th>
                    <th className="py-2 px-1 w-24 text-center font-medium">{L.unit}</th>
                    <th className={`py-2 ${EDIT_TH_PX} w-32 text-right font-medium`}>{L.unitPrice}</th>
                    {/* Disc. stays hidden until a row has (or drafts) a
                        discount — see showDiscountCol above. */}
                    {showDiscountCol && <th className={`py-2 ${EDIT_TH_PX} w-28 text-right font-medium`}>{L.lineDiscount}</th>}
                    {showTaxCol && <th className="py-2 px-1 w-14 text-center font-medium">{L.taxable}</th>}
                    <th className="py-2 pl-1 pr-6 sm:pr-10 w-36 text-right font-medium">{L.total}</th>
                  </tr>
                </thead>
                <tbody>
                  {section.items.map((item, index) => (
                    <SortableDocumentItemRow
                      key={item.id}
                      item={item}
                      sectionId={section.id}
                      dispatch={dispatch}
                      currencyCode={currencyCode}
                      lang={lang}
                      priceBookItems={priceBookItems}
                      L={L}
                      showDiscountCol={showDiscountCol}
                      isDiscountDraft={validDiscountDraftIds.includes(item.id)}
                      onAddDiscountDraft={addDiscountDraft}
                      onRemoveDiscountDraft={removeDiscountDraft}
                      showTaxCol={showTaxCol}
                      onEnterNext={() => handleEnterNext(index)}
                      onDuplicate={() =>
                        dispatch({
                          type: 'INSERT_ITEM',
                          sectionId: section.id,
                          index: index + 1,
                          item: toEditorItem(item),
                        })
                      }
                      onOpenDetails={onOpenItem ? () => onOpenItem(section.id, item.id) : undefined}
                    />
                  ))}
                </tbody>
              </table>
            </SortableContext>
          </DndContext>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="bg-muted/50 text-xs text-muted-foreground border-b border-border/50">
                <th className="py-1.5 pl-6 sm:pl-10 pr-2 text-left font-medium w-[40%]">{L.description}</th>
                <th className="py-1.5 px-2 w-[12%] text-center font-medium">{L.qty}</th>
                <th className="py-1.5 px-2 w-[13%] text-center font-medium">{L.unit}</th>
                <th className="py-1.5 px-2 w-[17%] text-right font-medium">{L.unitPrice}</th>
                <th className="py-1.5 pl-0 pr-6 sm:pr-10 w-[18%] text-right font-medium">{L.total}</th>
              </tr>
            </thead>
            <tbody>
              {section.items.map((item, idx) => (
                <tr
                  key={item.id}
                  data-track-section={`item:${item.id}`}
                  className={`border-b border-border/50 last:border-0 ${idx % 2 === 1 ? 'bg-muted/40' : ''}`}
                >
                  <td className="py-2 pl-6 sm:pl-10 pr-2 text-base">{documentLineDescription(item, lang)}</td>
                  <td className="py-2 px-2 text-base text-center tabular-nums">{item.quantity}</td>
                  <td className="py-2 px-2 text-base text-center">{displayUnit(item.unit, lang, item.quantity)}</td>
                  <td className="py-2 px-2 text-base text-right tabular-nums whitespace-nowrap">
                    {formatMoney(item.unit_price, currencyCode)}
                  </td>
                  <td className="py-2 pl-0 pr-6 sm:pr-10 text-base text-right tabular-nums font-medium whitespace-nowrap">
                    {formatMoney(item.total, currencyCode)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Add item — edit mode only, placed right after the last item. */}
      {isEditable && dispatch && (
        // sm+: the "+" (12px) sits in the ⋮ column (21px) and the label starts
        // at 40px with the item text.
        <div className="pl-6 pr-6 @3xl/doc:pl-[21px] @3xl/doc:pr-10 py-1.5 border-t border-dashed border-border/50">
          <button
            onClick={(e) => {
              // In the summary list the new line opens straight in the item
              // editor; the table keeps adding an empty row to type into.
              if (onOpenItem && isNarrowDocument(e.currentTarget)) {
                const itemId = 'temp-' + crypto.randomUUID()
                dispatch({ type: 'ADD_ITEM', sectionId: section.id, itemId })
                onOpenItem(section.id, itemId, true)
              } else {
                // Desktop: the new row takes the focus, so typing right after
                // "Add item" fills it (before, the text went nowhere and a space
                // re-pressed the button, piling up empty rows).
                const itemId = 'temp-' + crypto.randomUUID()
                dispatch({ type: 'ADD_ITEM', sectionId: section.id, itemId })
                focusRowDescription(itemId)
              }
            }}
            // Phones: the "+" hangs in the gutter so the label starts on the 24px rail.
            className="-ml-[18px] @3xl/doc:ml-0 text-sm text-muted-foreground hover:text-foreground flex items-center gap-1 @3xl/doc:gap-[7px] transition-colors select-none"
          >
            <Plus className="h-3.5 w-3.5 @3xl/doc:h-3 @3xl/doc:w-3" />
            {L.addItem}
          </button>
        </div>
      )}

      {/* Section subtotal */}
      {showSectionSubtotal && (
      <div
        data-page-block-id={`${section.id}-subtotal`}
        // Phones: label on the left rail, amount on the right rail, like the totals rows.
        className={`flex justify-between sm:justify-end items-center gap-3 ${SECTION_PX} py-2 border-t border-border/50 bg-muted/10`}
      >
        <span className="text-sm text-muted-foreground select-none">{L.sectionSubtotal}</span>
        <span className="text-sm font-semibold tabular-nums">
          {formatMoney(section.subtotal, currencyCode)}
        </span>
      </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// SortableDocumentSection — wraps DocumentSectionBlock with dnd-kit sortable
// ---------------------------------------------------------------------------

function SortableDocumentSection({
  section,
  dispatch,
  isEditable,
  brandColor,
  brandOnFill,
  currencyCode,
  L,
  lang,
  priceBookItems,
  onOpenItem,
  showTaxCol,
}: {
  section: DocumentSection
  dispatch: React.Dispatch<EstimateAction>
  isEditable: boolean
  brandColor: string
  brandOnFill: string
  currencyCode: string
  L: DocLabels
  lang: EstimateLanguage
  priceBookItems: PriceBookItem[]
  onOpenItem?: OpenItemEditor
  showTaxCol?: boolean
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: section.id })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  return (
    <div ref={setNodeRef} style={style}>
      <DocumentSectionBlock
        section={section}
        dispatch={dispatch}
        isEditable={isEditable}
        brandColor={brandColor}
        brandOnFill={brandOnFill}
        currencyCode={currencyCode}
        L={L}
        lang={lang}
        dragHandleProps={{ ...attributes, ...listeners, ref: setActivatorNodeRef }}
        priceBookItems={priceBookItems}
        onOpenItem={onOpenItem}
        showTaxCol={showTaxCol}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// DocumentTotals
// ---------------------------------------------------------------------------

// (Inside the paper only --card/--muted/--foreground are pinned light, so
// fields use bg-card, never bg-background, which follows the app theme.)
// Edit-mode totals: one three-column grid so every row reads on ONE line on
// every width: label | control (same width for all) | amount (right rail).
// The old layout let controls and amounts share the right edge, so on a phone
// the amount dropped to its own line under the control.
const TOTALS_GRID =
  'grid grid-cols-[minmax(0,1fr)_6.5rem_minmax(5.5rem,auto)] items-center gap-x-3 min-h-10 text-base'
const TOTALS_FIELD_BOX =
  'flex h-9 w-full items-center gap-1 rounded-md bg-muted/70 pl-2 pr-1 text-sm transition-colors focus-within:bg-card focus-within:ring-2 focus-within:ring-primary/30'

/** Numeric value with an optional % / $ unit toggle inside one field.
 *  An empty or zero value on blur calls onClear (the row goes back to its
 *  "+ Discount" / "+ Deposit" link). */
function UnitValueField({
  value,
  unit,
  otherUnit,
  onValue,
  onUnit,
  onClear,
  autoFocus,
  ariaLabel,
  testId,
}: {
  value: number
  /** Shown in the field: '%' or a currency symbol. */
  unit: string
  /** When set, tapping the unit switches to it. */
  otherUnit?: string
  onValue: (v: number) => void
  onUnit?: () => void
  onClear?: () => void
  autoFocus?: boolean
  ariaLabel: string
  testId?: string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const clientReady = useClientReady()
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (autoFocus && clientReady) inputRef.current?.focus()
  }, [autoFocus, clientReady])
  const shown = draft ?? (value ? String(Math.round(value * 100) / 100) : '')

  return (
    <div ref={boxRef} className={TOTALS_FIELD_BOX} data-testid={testId}>
      {clientReady && <EditPencil />}
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        disabled={!clientReady}
        value={shown}
        placeholder="0"
        aria-label={ariaLabel}
        onFocus={() => setDraft(shown)}
        onChange={(e) => {
          const raw = e.target.value.replace(',', '.').replace(/[^0-9.]/g, '')
          setDraft(raw)
          onValue(parseFloat(raw) || 0)
        }}
        onBlur={(e) => {
          setDraft(null)
          // Leaving for the unit toggle inside the same field is not leaving.
          if (boxRef.current?.contains(e.relatedTarget as Node | null)) return
          if (onClear && !(parseFloat(shown) > 0)) onClear()
        }}
        className="min-w-0 flex-1 bg-transparent text-right tabular-nums outline-none placeholder:text-muted-foreground/60"
      />
      {otherUnit && onUnit ? (
        <button
          type="button"
          disabled={!clientReady}
          onClick={onUnit}
          aria-label={`${unit} → ${otherUnit}`}
          className="flex h-7 min-w-7 items-center justify-center gap-0.5 rounded px-1 text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
        >
          {clientReady && <EditPencil />}
          {unit}
        </button>
      ) : (
        <span className="pr-1 text-muted-foreground">{unit}</span>
      )}
    </div>
  )
}

function EditableTotals({
  data,
  dispatch,
  brandText,
  L,
  defaultTaxRate,
}: {
  data: EstimateDocumentData
  dispatch: React.Dispatch<EstimateAction>
  brandText: string
  L: DocLabels
  defaultTaxRate?: number
}) {
  const { t } = useTranslation()
  const clientReady = useClientReady()
  const fmt = (v: number) => formatMoney(v, data.currency_code)
  const currency = getCurrencySymbol(data.currency_code)
  const taxPercent = Math.round(data.tax_rate * 10000) / 100
  const hasTaxDefault = defaultTaxRate !== undefined
  // Compare at 4-decimal precision (DB stores NUMERIC(5,4)) to avoid float noise.
  const isTaxOverridden =
    Math.round(data.tax_rate * 10000) !== Math.round((defaultTaxRate ?? 0) * 10000)
  const discountActive = data.discount_type != null
  const depositActive = (data.deposit_type ?? 'none') !== 'none'
  // Which field to focus right after its "+" link was used.
  const [focusKey, setFocusKey] = useState<'discount' | 'deposit' | null>(null)

  const discountIsPct = data.discount_type !== 'fixed'
  const depositIsPct = data.deposit_type !== 'amount'

  return (
    <div data-page-block-id="totals" data-track-section="totals" className="flex justify-end px-6 sm:px-10 py-6 border-t border-border/50">
      <div className="w-full max-w-sm">
        {/* Subtotal */}
        <div className={TOTALS_GRID}>
          <span className="text-muted-foreground select-none">{L.subtotal}</span>
          <span aria-hidden />
          <span className="text-right tabular-nums font-medium">{fmt(data.subtotal)}</span>
        </div>

        {/* Discount — only once added */}
        {discountActive && (
          <div data-testid="totals-discount-row" className={TOTALS_GRID}>
            <span className="text-muted-foreground select-none">{L.discount}</span>
            <UnitValueField
              value={data.discount_value}
              unit={discountIsPct ? '%' : currency}
              otherUnit={discountIsPct ? currency : '%'}
              autoFocus={focusKey === 'discount'}
              ariaLabel={L.discount}
              onValue={(v) =>
                dispatch({ type: 'UPDATE_DISCOUNT', discount_type: data.discount_type, discount_value: v })
              }
              onUnit={() =>
                dispatch({
                  type: 'UPDATE_DISCOUNT',
                  discount_type: discountIsPct ? 'fixed' : 'percentage',
                  discount_value: data.discount_value,
                })
              }
              onClear={() => {
                setFocusKey(null)
                dispatch({ type: 'UPDATE_DISCOUNT', discount_type: null, discount_value: 0 })
              }}
            />
            <span className="text-right tabular-nums font-medium">
              {data.discount_amount > 0 ? `-${fmt(data.discount_amount)}` : fmt(0)}
            </span>
          </div>
        )}

        {/* Tax — "Default" / "Reset to default" as a caption on its own line
            under the label (the label column is too narrow to hold it). */}
        <div data-testid="totals-tax-row" className={TOTALS_GRID}>
          <span className="text-muted-foreground select-none">{L.tax}</span>
          <UnitValueField
            value={taxPercent}
            unit="%"
            ariaLabel={L.tax}
            onValue={(pct) => dispatch({ type: 'UPDATE_TAX_RATE', tax_rate: pct / 100 })}
          />
          <span className="text-right tabular-nums font-medium">{fmt(data.tax_amount)}</span>
          {hasTaxDefault && (
            <span className="col-span-3 -mt-1 pb-1 text-xs select-none">
              {isTaxOverridden ? (
                <button
                  type="button"
                  disabled={!clientReady}
                  onClick={() => dispatch({ type: 'UPDATE_TAX_RATE', tax_rate: defaultTaxRate ?? 0 })}
                  className="inline-flex items-center gap-1 font-medium transition-colors hover:underline"
                  style={{ color: brandText }}
                >
                  <RotateCcw className="size-3" />
                  {L.resetToDefault}
                </button>
              ) : (
                <span className="text-muted-foreground">{L.usingDefault}</span>
              )}
            </span>
          )}
        </div>

        {/* Grand total — the one emphasized row; a size down on phones */}
        <div
          className="mt-2 flex items-baseline justify-between gap-3 border-t-2 pt-3"
          style={{ borderTopColor: brandText }}
        >
          <span className="text-2xl sm:text-3xl font-extrabold select-none">{L.grandTotal}</span>
          <span className="text-2xl sm:text-3xl font-extrabold tabular-nums" style={{ color: brandText }}>
            {fmt(data.total)}
          </span>
        </div>

        {/* Payment — deposit and balance due, apart from the price. -mx-3/px-3
            keeps the rows on the same rails as the lines above. */}
        {depositActive && (
          <div data-testid="totals-payment-box" className="mt-4 -mx-3 rounded-lg bg-muted/50 px-3 py-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground select-none">
              {L.payment}
            </p>
            <div data-testid="totals-deposit-row" className={TOTALS_GRID}>
              <span className="text-muted-foreground select-none">{L.deposit}</span>
              <UnitValueField
                value={data.deposit_value ?? 0}
                unit={depositIsPct ? '%' : currency}
                otherUnit={depositIsPct ? currency : '%'}
                autoFocus={focusKey === 'deposit'}
                ariaLabel={L.deposit}
                onValue={(v) =>
                  dispatch({
                    type: 'UPDATE_DEPOSIT',
                    deposit_type: depositIsPct ? 'percent' : 'amount',
                    deposit_value: v,
                  })
                }
                onUnit={() =>
                  dispatch({
                    type: 'UPDATE_DEPOSIT',
                    deposit_type: depositIsPct ? 'amount' : 'percent',
                    deposit_value: data.deposit_value ?? 0,
                  })
                }
                onClear={() => {
                  setFocusKey(null)
                  dispatch({ type: 'UPDATE_DEPOSIT', deposit_type: 'none', deposit_value: null })
                }}
              />
              <span className="text-right tabular-nums font-medium">{fmt(data.deposit)}</span>
            </div>
            <div className={TOTALS_GRID}>
              <span className="col-span-2 font-semibold select-none">{L.balanceDue}</span>
              <span className="text-right tabular-nums font-semibold">{fmt(data.balance_due)}</span>
            </div>
          </div>
        )}

        {/* Add what is not in use yet */}
        {(!discountActive || !depositActive) && (
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
            {!discountActive && (
              <button
                type="button"
                disabled={!clientReady}
                onClick={() => {
                  setFocusKey('discount')
                  dispatch({ type: 'UPDATE_DISCOUNT', discount_type: 'percentage', discount_value: 0 })
                }}
                className="flex items-center gap-1 py-1 text-sm font-medium select-none hover:underline underline-offset-4"
                style={{ color: brandText }}
              >
                <Plus className="h-3.5 w-3.5" />
                {L.discount}
              </button>
            )}
            {!depositActive && (
              <button
                type="button"
                disabled={!clientReady}
                onClick={() => {
                  setFocusKey('deposit')
                  dispatch({ type: 'UPDATE_DEPOSIT', deposit_type: 'percent', deposit_value: 0 })
                }}
                className="flex items-center gap-1 py-1 text-sm font-medium select-none hover:underline underline-offset-4"
                style={{ color: brandText }}
              >
                <Plus className="h-3.5 w-3.5" />
                {L.deposit}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function DocumentTotals({
  data,
  dispatch,
  isEditable,
  brandText,
  L,
  defaultTaxRate,
}: {
  data: EstimateDocumentData
  dispatch?: React.Dispatch<EstimateAction>
  isEditable: boolean
  brandText: string
  L: DocLabels
  /** R4 — company default tax rate (fraction); undefined when no default applies. */
  defaultTaxRate?: number
}) {
  if (isEditable && dispatch) {
    return (
      <EditableTotals
        data={data}
        dispatch={dispatch}
        brandText={brandText}
        L={L}
        defaultTaxRate={defaultTaxRate}
      />
    )
  }
  const fmt = (v: number) => formatMoney(v, data.currency_code)
  // PUI-02 (GUARD-03): view-mode deposit/balance-due READ the persisted server row
  // (total, balance_due, deposit_type) through the shared seam — never recompute.
  const dep = deriveDepositDisplay({
    total: data.total,
    deposit_type: data.deposit_type ?? 'none',
    deposit_value: data.deposit_value,
    balance_due: data.balance_due,
  })

  return (
    <div data-page-block-id="totals" data-track-section="totals" className="flex justify-end px-6 sm:px-10 py-6 border-t border-border/50">
      <div className={`w-full max-w-xs space-y-2`}>
        {/* Subtotal */}
        <div className="flex justify-between text-base">
          <span className="text-muted-foreground select-none">{L.subtotal}</span>
          <span className="tabular-nums font-medium">{fmt(data.subtotal)}</span>
        </div>

        {/* Discount */}
        {data.discount_amount > 0 ? (
          <div className="flex justify-between text-base">
            <span className="text-muted-foreground select-none">
              {L.discount}
              {isPercentageDiscount(data.discount_type) ? ` (${formatPercent(data.discount_value)})` : ''}
            </span>
            {/* Normal color, like the editor: red read as an error. */}
            <span className="tabular-nums font-medium">
              -{fmt(data.discount_amount)}
            </span>
          </div>
        ) : null}

        {/* Tax */}
        {data.tax_amount > 0 ? (
          <div className="flex justify-between text-base">
            <span className="text-muted-foreground select-none">
              {L.tax} ({formatPercent(data.tax_rate * 100)})
            </span>
            <span className="tabular-nums font-medium">{fmt(data.tax_amount)}</span>
          </div>
        ) : null}

        {/* Grand total */}
        <div
          className="flex justify-between items-baseline pt-3 border-t-2"
          style={{ borderTopColor: brandText }}
        >
          <span className="text-2xl sm:text-3xl font-extrabold select-none">{L.grandTotal}</span>
          <span className="text-2xl sm:text-3xl font-extrabold tabular-nums" style={{ color: brandText }}>
            {fmt(data.total)}
          </span>
        </div>

        {/* Payment — deposit due now and the balance, apart from the price
            (same box as the editor). Persisted-read (PUI-02), never recomputed.
            -mx-3/px-3 keeps the rows on the same rails as the lines above. */}
        {dep.showDeposit && (
          <div data-testid="totals-payment-box" className="mt-4 -mx-3 space-y-1 rounded-lg bg-muted/50 px-3 py-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground select-none">
              {L.payment}
            </p>
            <div className="flex justify-between text-base">
              <span className="text-muted-foreground select-none">
                {L.depositRequired}
                {data.deposit_type === 'percent' && data.deposit_value
                  ? ` (${formatPercent(data.deposit_value)})`
                  : ''}
              </span>
              <span className="tabular-nums font-medium">{fmt(dep.depositAmount)}</span>
            </div>
            <div className="flex justify-between items-baseline">
              <span className="text-base font-semibold select-none">{L.balanceDue}</span>
              <span className="text-base font-semibold tabular-nums">{fmt(dep.balanceDue)}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// DefaultStateIndicator — R4: shows whether an inherited field still matches
// the company default ("Default") or has been customized ("Customized" + a
// one-click reset). Only meaningful in edit mode, and only when a company
// default is known for the field.
// ---------------------------------------------------------------------------

function DefaultStateIndicator({
  isOverridden,
  onReset,
  L,
}: {
  isOverridden: boolean
  onReset: () => void
  L: DocLabels
}) {
  if (!isOverridden) {
    return (
      <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground select-none">
        {L.usingDefault}
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-700 select-none dark:bg-amber-500/15 dark:text-amber-400">
        {L.customized}
      </span>
      <button
        type="button"
        onClick={onReset}
        className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
      >
        <RotateCcw className="size-3" />
        {L.resetToDefault}
      </button>
    </span>
  )
}

// ---------------------------------------------------------------------------
// TermsBlock — a single labeled text block (view or inline edit)
// ---------------------------------------------------------------------------

function TermsBlock({
  label,
  value,
  field,
  dispatch,
  isEditable,
  autoFocus = false,
  defaultValue,
  L,
}: {
  label: string
  value: string | null
  field: 'notes' | 'timeline' | 'payment_terms' | 'warranty_terms'
  dispatch?: React.Dispatch<EstimateAction>
  isEditable: boolean
  autoFocus?: boolean
  /** R4 — company default for this field; undefined when no default applies. */
  defaultValue?: string | null
  L: DocLabels
}) {
  if (!isEditable && !value) return null

  const hasDefault = defaultValue !== undefined
  const isOverridden = (value ?? '').trim() !== (defaultValue ?? '').trim()

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground select-none">
          {label}
        </p>
        {isEditable && hasDefault && dispatch ? (
          <DefaultStateIndicator
            isOverridden={isOverridden}
            onReset={() =>
              dispatch({ type: 'UPDATE_FIELD', field, value: defaultValue || null })
            }
            L={L}
          />
        ) : null}
      </div>
      {isEditable && dispatch ? (
        <div className="flex min-w-0 items-start gap-1.5">
          <EditPencil className="mt-1.5" />
          <textarea
            value={value ?? ''}
            aria-label={label}
            onChange={(e) =>
              dispatch({ type: 'UPDATE_FIELD', field, value: e.target.value || null })
            }
            rows={2}
            autoFocus={autoFocus}
            className={`${INLINE_TEXTAREA_CLS} min-w-0 flex-1 [field-sizing:content] supports-[field-sizing:content]:w-auto supports-[field-sizing:content]:flex-initial supports-[field-sizing:content]:min-w-[8ch]`}
          />
        </div>
      ) : (
        <p className="text-base text-muted-foreground whitespace-pre-line leading-relaxed">
          {value}
        </p>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Phase 162-02 (DOCUX-03): the inline "no client linked" popover implementation
// that used to live here is gone — the consolidated ClientPicker
// (`components/clients/client-picker.tsx`) covers the inline variant via
// `variant="inline"`, and the DOCUX-03 grep gate enforces that nothing
// references the retired symbols.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// InlineProjectName — click-to-edit project name inside document
// ---------------------------------------------------------------------------

// Phase 162-03 (DOCUX-04) — reconciled with ProjectTitle's validation contract:
//   - empty draft → toast.error + stay editing (no server call)
//   - >200 char draft → toast.error + stay editing (no server call)
//   - no-op (trimmed === name) → close editing, no server call
//   - server error (onRename rejects) → revert draft to name, KEEP edit mode
//     open so user can retry. InlineProjectName does NOT re-toast — the
//     caller (handleRenameProject in estimate-editor.tsx) owns the single
//     user-visible error surface.
//   - Escape cancels + reverts draft
//   - autofocus + select-all on enter-edit
//   - maxLength=200 + aria-label="Project name"
//   - double-submit guard when isPending
// Underline is a thin solid border-b (transparent by default,
// foreground/40 on hover/focus-visible) — replaces the previous
// dotted hover-underline affordance.
// Exported so tests can render it in isolation.
/** Keeps a trailing edit control glued to the LAST WORD of a title that may
 *  wrap, so the pencil follows the text instead of sitting at the far edge of
 *  the block (owner, 2026-12-07). Long paragraphs keep their pencil in the
 *  top-right corner instead. */
function GluedToLastWord({ text, children }: { text: string; children: React.ReactNode }) {
  const cut = text.trimEnd().lastIndexOf(' ')
  return (
    <>
      {text.slice(0, cut + 1)}
      <span className="whitespace-nowrap">
        {text.slice(cut + 1)}
        {children}
      </span>
    </>
  )
}

export function InlineProjectName({
  name,
  onRename,
}: {
  name: string
  onRename: (v: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  const [isPending, startTransition] = useTransition()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  function enterEdit() {
    setDraft(name)
    setEditing(true)
  }

  function handleCancel() {
    setEditing(false)
    setDraft(name)
  }

  function handleSubmit() {
    // Double-submit guard (mirrors ProjectTitle L45)
    if (isPending) return

    const trimmed = draft.trim()

    // No-op if unchanged (mirrors ProjectTitle L48-53)
    if (trimmed === name) {
      setEditing(false)
      return
    }

    // Empty validation (mirrors ProjectTitle L56-59)
    if (trimmed.length === 0) {
      toast.error(localizedNotice(t, 'Project name is required'))
      return
    }
    // 200-char limit (mirrors ProjectTitle L60-63)
    if (trimmed.length > 200) {
      toast.error(localizedNotice(t, 'Name must be 200 characters or less'))
      return
    }

    startTransition(async () => {
      try {
        await onRename(trimmed)
        setEditing(false)
      } catch {
        // Error retry: revert draft, KEEP editing open so user can retry
        // (mirrors ProjectTitle L67-72 semantics). onRename's caller
        // (handleRenameProject in estimate-editor.tsx) surfaces the toast
        // — single-toast rule; InlineProjectName's catch only reverts.
        setDraft(name)
      }
    })
  }

  if (editing) {
    return (
      <div className="flex items-center gap-1.5">
        {!isPending && <EditPencil />}
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              handleSubmit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              handleCancel()
            }
          }}
          onBlur={handleSubmit}
          disabled={isPending}
          maxLength={200}
          aria-label={t('Project name')}
          className="text-xl font-bold bg-transparent border-b border-primary focus:outline-none w-full min-w-0 disabled:opacity-60"
        />
      </div>
    )
  }

  return (
    <p
      className="break-words text-xl font-bold cursor-pointer transition-colors border-b border-transparent hover:border-foreground/40 focus-visible:border-foreground/40 outline-none"
      tabIndex={0}
      onClick={enterEdit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          enterEdit()
        }
      }}
    >
      <GluedToLastWord text={name}>
        <EditPencil className="ml-1.5 inline-block align-middle" />
      </GluedToLastWord>
    </p>
  )
}

// ---------------------------------------------------------------------------
// Phase 162-04 (DOCUX-01, PITFALLS.md #1 + #8) — the legacy Add-Details
// popover component and the local ephemeral visibility mechanism were
// retired atomically here. Section visibility is now driven end-to-end by
// the gear-panel-persisted overrides on presentation_settings.sections,
// resolved via the Phase 161 pure resolver
// (resolvePresentationSettings + isSectionVisible).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// AttachedPhotoThumb — static (non-drag-sort) thumbnail for the attached-
// photos strip. Uses photo.url directly if pre-resolved (view/share mode);
// otherwise resolves a signed URL client-side (edit mode), mirroring the
// exact call PhotoCard already makes today.
// ---------------------------------------------------------------------------

function AttachedPhotoThumb({
  photo,
  onRemove,
}: {
  photo: DocumentPhoto
  onRemove?: () => void
}) {
  const { t } = useTranslation()
  const [imageUrl, setImageUrl] = useState<string | null>(photo.url ?? null)

  useEffect(() => {
    if (photo.url) {
      setImageUrl(photo.url)
      return
    }
    const supabase = createClient()
    createStorage(supabase)
      .getSignedUrl('photos', photo.storage_path, 3600)
      .then((signedUrl) => {
        setImageUrl(signedUrl)
      })
      .catch(() => {
        // signed URL failed — leave skeleton in place
      })
  }, [photo.url, photo.storage_path])

  return (
    <div>
      <div className="aspect-square overflow-hidden rounded-lg relative group ring-1 ring-border/50">
        {imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl}
            alt={photo.caption ?? ''}
            className="object-cover w-full h-full"
          />
        ) : (
          <Skeleton className="w-full h-full" />
        )}
        {onRemove && (
          <button
            onClick={onRemove}
            className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity bg-destructive text-destructive-foreground rounded-full p-1 hover:bg-destructive/90"
            aria-label={t('Remove photo')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {photo.caption && (
        <p className="mt-1.5 text-xs text-muted-foreground line-clamp-2">{photo.caption}</p>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// EstimateDocument — main export
// ---------------------------------------------------------------------------

export function EstimateDocument({
  mode,
  data,
  company,
  brandColor: brandColorProp,
  companyDefaults,
  client,
  projectName,
  projectType,
  language,
  estimateVersion,
  estimateSeq,
  estimateCreatedAt,
  dispatch,
  isReadOnly = false,
  projectId,
  onRenameProject,
  priceBookItems = [],
  onDetachPhoto,
  preparedBy,
  companyTerms,
}: EstimateDocumentProps) {
  const lang = (language ?? 'en') as EstimateLanguage
  // Printed labels follow the ESTIMATE language; the editing chrome (Add item,
  // Add section, price book search, placeholders...) never reaches the client,
  // so it follows the APP language (QA 2026-11-20: "Add item" showed in English
  // inside a Portuguese app because the estimate was in English).
  const appLang = useAppLanguage() as EstimateLanguage
  const docLabels = DOC_LABELS[lang] ?? DOC_LABELS.en
  const appLabels = DOC_LABELS[appLang] ?? DOC_LABELS.en
  const L = {
    ...docLabels,
    addItem: appLabels.addItem,
    addSection: appLabels.addSection,
    addDetails: appLabels.addDetails,
    summaryPlaceholder: appLabels.summaryPlaceholder,
    termsPlaceholder: appLabels.termsPlaceholder,
    searchPriceBook: appLabels.searchPriceBook,
    noMatches: appLabels.noMatches,
    customized: appLabels.customized,
    usingDefault: appLabels.usingDefault,
    resetToDefault: appLabels.resetToDefault,
    noClient: appLabels.noClient,
  }
  const brandColor = brandColorProp ?? company?.brand_primary_color ?? SYSTEM_COLORS.primary
  // Render-time WCAG adaptation (stored brand color never mutated):
  const brandText = ensureReadableOnWhite(brandColor) // brand color as text on white
  const brandOnFill = readableTextColor(brandColor, { largeText: true }) // bold banner/section bands: AA-large rule; fixed foreground over a brand fill
  const isEditable = mode === 'edit' && !isReadOnly

  // Phase 162-04 (DOCUX-01) — section visibility is now driven by the
  // presentation_settings JSONB (persisted via the gear panel), resolved
  // through the Phase 161 pure resolver. Non-destructive: hiding a section
  // via the panel leaves data[field] intact so re-showing restores content.
  const resolvedSettings = resolvePresentationSettings(data.presentation_settings)

  // Default displayed estimate number: zero-padded per-company sequence when available,
  // otherwise falls back to the per-project version (legacy behavior).
  const defaultEstimateNumber =
    estimateSeq && estimateSeq > 0
      ? String(estimateSeq).padStart(4, '0')
      : String(estimateVersion)

  // View/PDF: skip items with empty descriptions and sections that end up empty.
  // SENDHUB-04 (Phase 163): close the Phase 162 gap — gate the line-items block on
  // the resolver's 'sections' toggle. WRAP the existing empty-item filter (do NOT
  // replace it — editor-mode content-nullability preservation still lives here).
  // The isEditable branch stays unwrapped because Phase 162 established that
  // hiding sections in the editor makes the toggle unusable; only VIEW-mode
  // (share page + PDF) applies the resolver gate.
  const visibleSections = isEditable
    ? data.sections
    : isSectionVisible(resolvedSettings, 'sections')
      ? data.sections
          .map((s) => ({ ...s, items: s.items.filter((i) => i.description.trim() !== '') }))
          .filter((s) => s.items.length > 0)
      : []

  const sectionSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  function handleSectionDragEnd(event: DragEndEvent) {
    if (!dispatch) return
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIdx = data.sections.findIndex((s) => s.id === active.id)
    const newIdx = data.sections.findIndex((s) => s.id === over.id)
    if (oldIdx === -1 || newIdx === -1) return
    const reordered = arrayMove(
      data.sections.map((s) => s.id),
      oldIdx,
      newIdx
    )
    dispatch({ type: 'REORDER_SECTIONS', sectionIds: reordered })
  }

  // ---- Mobile item editor sheet -------------------------------------------
  // Tracked by POSITION, not id: an autosave remaps temp- ids to server uuids
  // (MARK_SAVED) while the sheet is open, and section blocks are keyed by id,
  // so an id-based target would vanish mid-typing. The sheet is modal, so
  // nothing can reorder sections or items underneath it.
  const { t: tUi } = useTranslation()
  // Phones, edit mode: the document top (company, title band, project/client,
  // summary) folds into one compact card so the line items start near the top.
  const [mobileTopOpen, setMobileTopOpen] = useState(false)
  const foldMobileTop = isEditable && !mobileTopOpen
  const [itemEditor, setItemEditor] = useState<
    { sectionIndex: number; itemIndex: number; isNew: boolean; side: 'bottom' | 'right' } | null
  >(null)
  // The per-line Tax column only means something when the estimate charges
  // tax; with no tax it is hidden (the switch stays in the item Details).
  const estimateChargesTax = (data.tax_rate ?? 0) > 0 || (data.tax_amount ?? 0) > 0
  const sectionsRef = useRef(data.sections)
  sectionsRef.current = data.sections

  const openItemEditor: OpenItemEditor = (sectionId, itemId, isNew = false) => {
    const sectionIndex = data.sections.findIndex((s) => s.id === sectionId)
    if (sectionIndex === -1) return
    const existing = data.sections[sectionIndex].items.findIndex((i) => i.id === itemId)
    // A just-added item is not in `data` yet (same tick): it is appended last.
    const itemIndex = existing === -1 ? data.sections[sectionIndex].items.length : existing
    // Phones get the bottom sheet; wider screens (desktop "Details") a side drawer.
    setItemEditor({ sectionIndex, itemIndex, isNew, side: isMobileViewport() ? 'bottom' : 'right' })
  }

  const editorSection = itemEditor ? data.sections[itemEditor.sectionIndex] : undefined
  const editorItem = itemEditor ? editorSection?.items[itemEditor.itemIndex] ?? null : null

  function handleDeleteEditorItem() {
    if (!dispatch || !itemEditor || !editorSection || !editorItem) return
    const { sectionIndex, itemIndex } = itemEditor
    const removed = toEditorItem(editorItem)
    dispatch({ type: 'REMOVE_ITEM', sectionId: editorSection.id, itemId: editorItem.id })
    setItemEditor(null)
    toast(localizedNotice(tUi, 'Item deleted'), {
      action: {
        label: localizedNotice(tUi, 'Undo'),
        onClick: () => {
          // Resolve the section at undo time: a save may have remapped its id.
          const section = sectionsRef.current[sectionIndex]
          if (!section) return
          dispatch({ type: 'INSERT_ITEM', sectionId: section.id, index: itemIndex, item: removed })
        },
      },
    })
  }

  function handleDuplicateEditorItem() {
    if (!dispatch || !itemEditor || !editorSection || !editorItem) return
    const index = itemEditor.itemIndex + 1
    dispatch({
      type: 'INSERT_ITEM',
      sectionId: editorSection.id,
      index,
      item: toEditorItem(editorItem),
    })
    // Keep editing on the copy, the usual next step after duplicating.
    setItemEditor({ ...itemEditor, itemIndex: index, isNew: false })
    toast.success(localizedNotice(tUi, 'Item duplicated'))
  }

  function handleAddAnotherItem() {
    if (!dispatch || !itemEditor || !editorSection) return
    // The line being entered is the section's last; the next one goes after it.
    const itemId = 'temp-' + crypto.randomUUID()
    dispatch({ type: 'ADD_ITEM', sectionId: editorSection.id, itemId })
    setItemEditor({
      ...itemEditor,
      itemIndex: editorSection.items.length,
      isNew: true,
    })
  }

  const companyAddr = company ? formatAddress(company) : null
  const clientAddr = client ? formatAddress(client) : null
  // hasTerms wraps the terms container; each individual TermsBlock also
  // gates on `(isEditable || data[field] != null)` below. In view mode with
  // all null terms this still evaluates true iff at least one has content,
  // which prevents an empty bordered wrapper from rendering.
  const isTermVisible = (field: 'payment_terms' | 'timeline' | 'warranty_terms' | 'notes') =>
    isSectionVisible(resolvedSettings, field) &&
    (isEditable || data[field] != null)
  // Phase 185 (PGMODE-02/03) — a company with ONLY estimate-terms enabled
  // (all 4 other terms fields empty) must still render the wrapping
  // container, so this is a 5th OR-branch alongside the 4 existing checks.
  // SEED-056: the fine-print card is a normal block now (absent key => visible, so
  // legacy estimates are unchanged).
  const hasCompanyTerms =
    !!(companyTerms?.enabled && companyTerms.text) &&
    isSectionVisible(resolvedSettings, 'estimate_terms')
  const hasTerms =
    hasCompanyTerms ||
    isTermVisible('payment_terms') ||
    isTermVisible('timeline') ||
    isTermVisible('warranty_terms') ||
    isTermVisible('notes')

  return (
    <div
      // Subtle 8px corner and no outline: the old 24px radius with a 4px grey
      // border read as a heavy frame around the page.
      // @container/doc: the item table vs summary list switch follows the
      // paper's width (see DOC_TABLE_MIN_WIDTH), not the window's.
      className="@container/doc rounded-[8px] shadow-lg overflow-hidden"
      data-estimate-doc=""
      data-scheme="light"
      style={{
        backgroundColor: '#ffffff',
        colorScheme: 'light',
        '--foreground': '240 10% 3.9%',
        '--muted-foreground': '240 3.8% 46.1%',
        '--muted': '240 4.8% 95.9%',
        '--border': '240 5.9% 90%',
        '--card': '0 0% 100%',
        '--card-foreground': '240 10% 3.9%',
        // Form fields on the paper use the light field tokens (app/globals.css).
        '--field': '0 0% 100%',
        '--field-border': '240 5% 76%',
        '--field-border-hover': '240 5% 60%',
        '--field-placeholder': '240 4% 60%',
        // The document forces a light "paper" surface. The glass tokens must be
        // overridden too, otherwise glass cards nested in the paper (e.g. the
        // mobile item rows) inherit the app's DARK glass fill and render as
        // dark-grey slabs with near-invisible labels on white. Pin them light.
        '--glass-bg': 'rgba(255, 255, 255, 0.65)',
        '--glass-bg-strong': 'rgba(255, 255, 255, 0.97)',
        '--glass-border': 'rgba(15, 23, 42, 0.08)',
        color: 'hsl(240 10% 3.9%)',
      } as React.CSSProperties}
    >
      {/* Phones, edit mode: compact card standing in for the folded top. */}
      {isEditable && !mobileTopOpen && (
        <button
          type="button"
          onClick={() => setMobileTopOpen(true)}
          data-testid="mobile-doc-top-compact"
          className="sm:hidden w-full px-6 py-4 text-left border-b border-border"
          style={{ borderTopWidth: 3, borderTopStyle: 'solid', borderTopColor: brandColor }}
        >
          <span className="block text-xs font-semibold uppercase tracking-widest text-muted-foreground select-none">
            {L.project}
          </span>
          <span className="mt-1 block line-clamp-2 text-lg font-bold leading-snug">{projectName}</span>
          <span className="mt-1 flex flex-wrap gap-x-1.5 text-sm text-muted-foreground">
            {[
              client?.name,
              formatDate(data.estimate_date ?? estimateCreatedAt, lang),
              `#${data.estimate_number || defaultEstimateNumber}`,
            ]
              .filter(Boolean)
              .map((part, i) => (
                <span key={i} className="whitespace-nowrap">
                  {i > 0 && <span aria-hidden className="mr-1.5">·</span>}
                  {part}
                </span>
              ))}
          </span>
          <span className="mt-2 flex items-center gap-1 text-sm font-medium" style={{ color: brandText }}>
            <EditPencil />
            {tUi('Show estimate details')}
            <ChevronDown className="h-4 w-4" />
          </span>
        </button>
      )}

      {/* The document top. Folded on phones while editing (see the compact card
          above); always shown on sm+ and in view mode (share page, PDF). */}
      <EditOnlyWrapper wrap={isEditable} className={foldMobileTop ? 'hidden sm:block' : undefined}>
      {/* Company header — only when company provided (share/view mode + editor) */}
      {company && (
        <div
          data-track-section="header"
          // Logo stays to the right of the company info at every width (it
          // used to drop below it on phones via flex-col).
          className={`flex flex-row items-start justify-between gap-4 ${SECTION_PX} py-4 sm:py-6 border-b border-border`}
          style={{ borderTopWidth: 3, borderTopStyle: 'solid', borderTopColor: brandColor }}
        >
          {/* LEFT — company info (Quick-260526-jo4) */}
          <div className="min-w-0 flex-1">
            <p className="font-bold text-2xl leading-tight break-words">
              {company.name}
            </p>
            {company.owner_name && (
              <p className="text-xs text-muted-foreground mt-0.5">{company.owner_name}</p>
            )}
            <CompanyContactLinks
              phone={company.phone}
              email={company.email}
              website={company.website}
            />
            {companyAddr && (
              <p className="text-xs text-muted-foreground mt-0.5 whitespace-pre-line">
                {companyAddr}
              </p>
            )}
          </div>

          {/* RIGHT — logo (Quick-260526-jo4) */}
          {company.logo_url && (
            <div className="flex-shrink-0">
              {/* Phase 190 (URL-03/W2): skip /_next/image — same rationale as
                  components/share/estimate-document-modern.tsx. The logo is now
                  a same-origin /storage/logos/... path whose proxy response is
                  already correctly cached (max-age=300, stale-while-revalidate);
                  the optimizer's 31-day minimumCacheTTL would pin a stale logo,
                  and the editor is where a just-uploaded logo must appear. */}
              <Image
                src={company.logo_url}
                alt={company.name}
                width={64}
                height={64}
                className="h-12 w-12 rounded object-contain sm:h-16 sm:w-16"
                unoptimized
              />
            </div>
          )}
        </div>
      )}

      {/* ESTIMATE title */}
      <div
        className="py-3 sm:py-6 px-6 sm:px-10 text-center"
        style={{ backgroundColor: brandColor }}
      >
        <h1
          className="text-2xl sm:text-4xl font-extrabold tracking-widest select-none"
          style={{ color: brandOnFill }}
        >
          {L.estimate}
        </h1>
      </div>

      {/* Info grid: PROJECT | BILL TO */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 px-6 sm:px-10 py-6 sm:py-8 border-b border-border/50">
        {/* PROJECT */}
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-1.5 select-none">
            {L.project}
          </p>
          {isEditable && onRenameProject ? (
            <InlineProjectName name={projectName} onRename={onRenameProject} />
          ) : (
            <p className="text-xl font-bold">{projectName}</p>
          )}
          {projectType && (
            <p className="text-base text-muted-foreground mt-2 capitalize">
              {formatProjectType(projectType)}
            </p>
          )}
          {isEditable && dispatch ? (
            <div className="mt-3 flex items-center gap-1.5 text-base text-muted-foreground">
              <span className="shrink-0 select-none">{L.date}:</span>
              <DatePopover
                value={data.estimate_date ?? estimateCreatedAt.slice(0, 10)}
                lang={lang}
                onChange={(v) =>
                  dispatch({ type: 'UPDATE_FIELD', field: 'estimate_date', value: v })
                }
              />
            </div>
          ) : (
            <p className="text-base text-muted-foreground mt-3">
              {L.date}: {formatDate(data.estimate_date ?? estimateCreatedAt, lang)}
            </p>
          )}
          {/* SEED-056 (D4): header line, only when the valid_until block is on. */}
          {isSectionVisible(resolvedSettings, 'valid_until') && data.valid_until && (
            <p className="mt-2 text-base text-muted-foreground" data-testid="valid-until">
              {L.validUntil}: {formatDate(data.valid_until, lang)}
            </p>
          )}
          {isEditable && dispatch ? (
            <div className="mt-2 flex items-center gap-1.5 text-base text-muted-foreground">
              <span className="shrink-0 select-none whitespace-pre">{L.estimateNum}</span>
              <EditPencil />
              <input
                value={data.estimate_number ?? defaultEstimateNumber}
                aria-label={L.estimateNum}
                onChange={(e) =>
                  dispatch({ type: 'UPDATE_FIELD', field: 'estimate_number', value: e.target.value || null })
                }
                className="bg-transparent border-b border-transparent hover:border-border focus:border-primary focus:outline-none text-base w-28 min-w-0 tabular-nums [field-sizing:content] supports-[field-sizing:content]:w-auto supports-[field-sizing:content]:min-w-[3ch]"
              />
            </div>
          ) : (
            <p className="text-base text-muted-foreground mt-2 tabular-nums">
              {L.estimateNum}{data.estimate_number ?? defaultEstimateNumber}
            </p>
          )}
        </div>

        {/* Bill To is printed only when a client is linked. */}
        {(client || (isEditable && projectId)) && (
          <div className="group">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground select-none">
                {L.billTo}
              </p>
            </div>
            <div className="space-y-0.5">
              {isEditable && projectId ? (
                // The name keeps the rail shared with the email and phone below;
                // the pencil button follows it (its 40px touch target overlaps
                // the line box instead of pushing the name right or down).
                <p className="min-w-0 break-words text-xl font-bold">
                  <GluedToLastWord text={client?.name ?? L.noClient}>
                    {/* -my-3 keeps the 40px touch target from growing the line. */}
                    <span className="-my-3 -ml-1 inline-flex align-middle">
                      <ClientPicker
                        projectId={projectId}
                        currentClientId={client?.id ?? null}
                        variant="billTo"
                        align="start"
                      />
                    </span>
                  </GluedToLastWord>
                </p>
              ) : (
                <p className="text-xl font-bold">{client?.name}</p>
              )}
              {client?.email && (
                <p className="text-base text-muted-foreground mt-1 [overflow-wrap:anywhere]">{client.email}</p>
              )}
              {client?.phone && (
                <p className="text-base text-muted-foreground">
                  {formatPhoneForDisplay(client.phone)}
                </p>
              )}
              {clientAddr && (
                <p className="text-base text-muted-foreground whitespace-pre-line">{clientAddr}</p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Summary — visibility driven by presentation_settings.sections.summary.
          View mode additionally auto-suppresses empty content (preserves the
          pre-Phase-162 share-page behavior for legacy estimates whose
          presentation_settings is null → resolver returns all visible). Edit
          mode always renders when visible so the owner can type into it. */}
      {isSectionVisible(resolvedSettings, 'summary') &&
        (isEditable || data.summary != null) && (
        <div className="px-6 sm:px-10 py-4 border-b border-border/50">
          <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-1.5 select-none">
            {L.summary}
          </p>
          {isEditable && dispatch ? (
            <div className="flex min-w-0 items-start gap-1.5">
              <EditPencil className="mt-1.5" />
              <textarea
                value={data.summary ?? ''}
                aria-label={L.summary}
                onChange={(e) =>
                  dispatch({
                    type: 'UPDATE_FIELD',
                    field: 'summary',
                    value: e.target.value || null,
                  })
                }
                rows={3}
                autoFocus={false}
                className={`${INLINE_TEXTAREA_CLS} min-w-0 flex-1 [field-sizing:content] supports-[field-sizing:content]:w-auto supports-[field-sizing:content]:flex-initial supports-[field-sizing:content]:min-w-[8ch]`}
              />
            </div>
          ) : (
            <p className="text-base text-muted-foreground whitespace-pre-line leading-relaxed">
              {data.summary}
            </p>
          )}
        </div>
      )}

        {isEditable && mobileTopOpen && (
          <div className="sm:hidden px-6 py-3 border-b border-border/50">
            <button
              type="button"
              onClick={() => setMobileTopOpen(false)}
              className="flex items-center gap-1 text-sm font-medium"
              style={{ color: brandText }}
            >
              {tUi('Hide estimate details')}
              <ChevronUp className="h-4 w-4" />
            </button>
          </div>
        )}
      </EditOnlyWrapper>

      {/* Sections */}
      <div data-track-section="line-items" className="divide-y divide-border">
        {isEditable && dispatch ? (
          <DndContext
            id="dnd-sections"
            sensors={sectionSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleSectionDragEnd}
          >
            <SortableContext
              items={data.sections.map((s) => s.id)}
              strategy={verticalListSortingStrategy}
            >
              {data.sections.map((section) => (
                <SortableDocumentSection
                  key={section.id}
                  section={section}
                  dispatch={dispatch}
                  isEditable={isEditable}
                  brandColor={brandColor}
                  brandOnFill={brandOnFill}
                  currencyCode={data.currency_code}
                  L={L}
                  lang={lang}
                  priceBookItems={priceBookItems}
                  onOpenItem={openItemEditor}
                  showTaxCol={estimateChargesTax}
                />
              ))}
            </SortableContext>
          </DndContext>
        ) : (
          visibleSections.map((section) => (
            <DocumentSectionBlock
              key={section.id}
              section={section}
              isEditable={false}
              brandColor={brandColor}
              brandOnFill={brandOnFill}
              currencyCode={data.currency_code}
              L={L}
              lang={lang}
              showSectionSubtotal={visibleSections.length > 1}
            />
          ))
        )}
      </div>

      {/* Mobile item editor (one item at a time). Rendered for the editable
          document only; it portals out of the paper, so it uses app colors. */}
      {isEditable && dispatch && (
        <ItemEditorSheet
          item={editorItem}
          isNew={itemEditor?.isNew}
          side={itemEditor?.side}
          editorKey={itemEditor ? `${itemEditor.sectionIndex}:${itemEditor.itemIndex}` : undefined}
          onClose={() => {
            // A new line closed without any content is dropped, so tapping
            // "Add item" by mistake leaves nothing behind.
            if (
              itemEditor?.isNew &&
              editorSection &&
              editorItem &&
              !editorItem.description.trim() &&
              editorItem.unit_price === 0
            ) {
              dispatch({ type: 'REMOVE_ITEM', sectionId: editorSection.id, itemId: editorItem.id })
            }
            setItemEditor(null)
          }}
          onUpdate={(field, value) => {
            if (!editorSection || !editorItem) return
            dispatch({ type: 'UPDATE_ITEM', sectionId: editorSection.id, itemId: editorItem.id, field, value })
          }}
          onSelectPriceBookItem={(pb) => {
            if (!editorSection || !editorItem) return
            dispatch({
              type: 'APPLY_PRICE_BOOK_ITEM',
              sectionId: editorSection.id,
              itemId: editorItem.id,
              item: pb,
            })
          }}
          onDelete={handleDeleteEditorItem}
          onDuplicate={handleDuplicateEditorItem}
          onAddAnother={handleAddAnotherItem}
          currencyCode={data.currency_code}
          unitOptions={resolveUnitOptions(lang, editorItem?.unit ?? null)}
          priceBookItems={priceBookItems}
        />
      )}

      {/* Add section / details — edit mode only */}
      {isEditable && dispatch && (
        <div className="px-6 sm:px-10 py-3 border-t border-dashed border-border/50 flex items-center gap-2">
          {/* A plain row like "Add item": the "+" hangs in the gutter so the
              label starts on the text rail (24px phones, 40px sm+). */}
          <button
            onClick={() => dispatch({ type: 'ADD_SECTION' })}
            className="-ml-[18px] text-sm font-medium flex items-center gap-1 py-1.5 select-none hover:underline underline-offset-4"
            style={{ color: brandText }}
          >
            <Plus className="h-3.5 w-3.5" />
            {L.addSection}
          </button>
          {/* Phase 162-04 (DOCUX-01) — the Add-details popover trigger is
              gone; section show/hide is now the gear panel's Document
              Sections toggles (presentation_settings.sections via
              resolvePresentationSettings). Non-destructive: hiding a
              section leaves data[field] intact for a later un-hide. */}
        </div>
      )}

      {/* Totals */}
      <DocumentTotals
        data={data}
        dispatch={dispatch}
        isEditable={isEditable}
        brandText={brandText}
        L={L}
        defaultTaxRate={companyDefaults?.tax_rate}
      />

      {/* Terms — visibility driven by presentation_settings.sections. View mode
          additionally auto-suppresses null content (byte-identical to today
          for legacy estimates). Edit mode always renders visible sections
          so the owner has a textarea to type into. */}
      {hasTerms && (
        <div data-track-section="terms" className="px-6 sm:px-10 py-6 border-t border-border/50 space-y-4">
          {/* Phase 185 (PGMODE-02/03) — company-level "Estimate Terms" card,
              read-only (no dispatch — company-level data, not editable
              through this surface). Rendered FIRST, matching the PDF's
              content order (estimate-terms -> payment/timeline/warranty/
              notes). Absent when companyTerms is omitted (share webview). */}
          {hasCompanyTerms && (
            <div
              data-page-block-id="terms-estimate"
              className="rounded-lg border border-border/50 p-4"
              style={{ backgroundColor: cardTintFill(brandColor) }}
            >
              <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground select-none mb-1.5">
                {L.estimateTerms}
              </p>
              <p className="text-base text-muted-foreground whitespace-pre-line leading-relaxed">
                {companyTerms!.text}
              </p>
            </div>
          )}
          {isSectionVisible(resolvedSettings, 'payment_terms') &&
            (isEditable || data.payment_terms != null) && (
            <div
              data-page-block-id="terms-payment"
              className="rounded-lg border border-border/50 p-4"
              style={{ backgroundColor: cardTintFill(brandColor) }}
            >
              <TermsBlock
                label={L.paymentTerms}
                value={data.payment_terms}
                field="payment_terms"
                dispatch={dispatch}
                isEditable={isEditable}
                autoFocus={false}
                defaultValue={companyDefaults?.payment_terms}
                L={L}
              />
            </div>
          )}
          {isSectionVisible(resolvedSettings, 'timeline') &&
            (isEditable || data.timeline != null) && (
            <div
              data-page-block-id="terms-timeline"
              data-track-section="timeline"
              className="rounded-lg border border-border/50 p-4"
              style={{ backgroundColor: cardTintFill(brandColor) }}
            >
              <TermsBlock
                label={L.timeline}
                value={data.timeline}
                field="timeline"
                dispatch={dispatch}
                isEditable={isEditable}
                autoFocus={false}
                L={L}
              />
            </div>
          )}
          {isSectionVisible(resolvedSettings, 'warranty_terms') &&
            (isEditable || data.warranty_terms != null) && (
            <div
              data-page-block-id="terms-warranty"
              className="rounded-lg border border-border/50 p-4"
              style={{ backgroundColor: cardTintFill(brandColor) }}
            >
              <TermsBlock
                label={L.warranty}
                value={data.warranty_terms}
                field="warranty_terms"
                dispatch={dispatch}
                isEditable={isEditable}
                autoFocus={false}
                defaultValue={companyDefaults?.warranty_terms}
                L={L}
              />
            </div>
          )}
          {isSectionVisible(resolvedSettings, 'notes') &&
            (isEditable || data.notes != null) && (
            <div
              data-page-block-id="terms-notes"
              className="rounded-lg border border-border/50 p-4"
              style={{ backgroundColor: cardTintFill(brandColor) }}
            >
              <TermsBlock
                label={L.notes}
                value={data.notes}
                field="notes"
                dispatch={dispatch}
                isEditable={isEditable}
                autoFocus={false}
                L={L}
              />
            </div>
          )}
        </div>
      )}

      {/* Signature — PDFPAR-02, net-new. Data-presence gated only (no
          presentation_settings key exists for it per CONTEXT.md's locked
          rule — Pitfall 3). Position: Terms -> Signature -> Prepared-by -> Photos. */}
      {data.signature && (
        <div data-page-block-id="signature" data-track-section="signature" className="px-6 sm:px-10 py-6 border-t border-border/50">
          <div
            className="rounded-lg border border-border/50 p-4"
            style={{ backgroundColor: cardTintFill(brandColor) }}
          >
            <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-3 select-none">
              {L.signedBy}
            </p>
            <div className="flex flex-col gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={data.signature.signatureDataUrl}
                alt={L.signedBy}
                className="aspect-[15/4] w-full object-contain"
              />
              <div className="min-w-0">
                <p className="text-base font-semibold">{data.signature.signerName}</p>
                <p className="text-sm text-muted-foreground">{formatDate(data.signature.signedAt, lang)}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Prepared-by — Phase 185 (PGMODE-02/03), net-new. Rendered ONLY when
          the caller supplies `preparedBy` (the editor's two call sites do;
          the public share webview passes neither prop and never renders
          this). Position matches the PDF / blocksFromModel order:
          Terms -> Signature -> Prepared-by -> Photos. */}
      {preparedBy && (
        <div data-page-block-id="prepared-by" className="px-6 sm:px-10 py-6 border-t border-border/50">
          <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-1.5 select-none">
            {L.preparedBy}
          </p>
          <p className="text-base text-muted-foreground">{preparedBy}</p>
        </div>
      )}

      {/* Attached photos — gated on presentation_settings.sections.photos AND
          non-empty list. Anchor scope note (Phase 185, 185-03-PLAN.md): only
          the FIRST photo-row (photo-row-0) is anchored — per-row internal
          anchors for photo-row-N (N>0, matching blocksFromModel's
          photosPerRow chunking) are out of scope this phase: the editor's
          responsive CSS grid has no equivalent to the PDF's fixed-width row
          chunking, so an estimate whose photos alone span an internal page
          break shows an approximate (not exact) sheet boundary there — a
          documented, accepted gap. */}
      {isSectionVisible(resolvedSettings, 'photos') && data.attachedPhotos && data.attachedPhotos.length > 0 && (
        <div data-page-block-id="photo-row-0" data-track-section="photos" className="px-6 sm:px-10 py-6 border-t border-border/50">
          <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-3 select-none">
            {L.photos}
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {data.attachedPhotos.map((photo) => (
              <AttachedPhotoThumb
                key={photo.id}
                photo={photo}
                onRemove={
                  isEditable && onDetachPhoto
                    ? () => onDetachPhoto(photo.id)
                    : undefined
                }
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
