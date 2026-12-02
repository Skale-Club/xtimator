'use client'

import { useState, type ReactNode } from 'react'
import { FilterChoice, FilterSection } from '@/components/ui/list-toolbar'
import { useTranslation } from '@/lib/i18n/use-translation'
import {
  INTEREST_OPTIONS,
  PERIOD_OPTIONS,
  STATUS_OPTIONS,
  parseAmount,
  type ProjectListFilters,
} from '@/lib/projects/list-filters'

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value]
}

/** The project filters inside the list's Filters panel (popover from sm up, bottom sheet on phones). */
export function ProjectFilterFields({ value, onChange, showEstimateFilters, clientFilter }: {
  value: ProjectListFilters
  onChange: (next: ProjectListFilters) => void
  /** Status and Client interest need the estimate statuses the caller loaded. */
  showEstimateFilters: boolean
  clientFilter?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <>
      {showEstimateFilters && (
        <>
          <FilterSection label={t('Status')}>
            {STATUS_OPTIONS.map((o) => (
              <FilterChoice
                key={o.value}
                selected={value.statuses.includes(o.value)}
                onClick={() => onChange({ ...value, statuses: toggle(value.statuses, o.value) })}
              >
                {t(o.label)}
              </FilterChoice>
            ))}
          </FilterSection>
          <FilterSection label={t('Client interest')}>
            {INTEREST_OPTIONS.map((o) => (
              <FilterChoice
                key={o.value}
                selected={value.interest.includes(o.value)}
                onClick={() => onChange({ ...value, interest: toggle(value.interest, o.value) })}
              >
                {t(o.label)}
              </FilterChoice>
            ))}
          </FilterSection>
        </>
      )}
      {clientFilter && <FilterSection label={t('Client')}>{clientFilter}</FilterSection>}
      <FilterSection label={t('Period')}>
        {PERIOD_OPTIONS.map((o) => (
          <FilterChoice
            key={o.value}
            selected={value.days === o.value}
            onClick={() => onChange({ ...value, days: value.days === o.value ? null : o.value })}
          >
            {t(o.label)}
          </FilterChoice>
        ))}
      </FilterSection>
      <FilterSection label={t('Value')}>
        <AmountInput label={t('Minimum')} amount={value.min} onChange={(min) => onChange({ ...value, min })} />
        <AmountInput label={t('Maximum')} amount={value.max} onChange={(max) => onChange({ ...value, max })} />
      </FilterSection>
    </>
  )
}

function AmountInput({ label, amount, onChange }: {
  label: string
  amount: number | null
  onChange: (amount: number | null) => void
}) {
  // The text is kept apart from the number so "12." can be typed. When the
  // number changes from outside ("Clear filters"), the text follows it.
  const [text, setText] = useState(amount === null ? '' : String(amount))
  const [seen, setSeen] = useState(amount)
  if (amount !== seen) {
    setSeen(amount)
    if (amount !== parseAmount(text.replace(/\.$/, ''))) setText(amount === null ? '' : String(amount))
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      placeholder={label}
      aria-label={label}
      onChange={(event) => {
        const next = event.target.value.replace(/[^\d.]/g, '')
        setText(next)
        onChange(parseAmount(next.replace(/\.$/, '')))
      }}
      className="h-9 w-0 min-w-0 flex-1 rounded-lg border border-field-border bg-field px-3 text-base text-foreground outline-none placeholder:text-muted-foreground hover:border-field-border-hover focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
    />
  )
}
