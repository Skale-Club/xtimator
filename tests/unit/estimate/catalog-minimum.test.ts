import { describe, expect, it } from 'vitest'
import { anchorAndClampSections } from '@/lib/ai/price-anchoring'
import { computeEstimateTotals } from '@/lib/estimate/compute-totals'
import { mergeRefinement } from '@/lib/estimate/refine-merge'
import { minimumChargeLabel } from '@/lib/estimate/document/minimum-charge'
import type { EditorItem } from '@/components/workspace/estimate/use-estimate-reducer'

const entry = {
  name: 'Floor cleaning', unit: 'sq ft', pricing_type: 'area_based',
  price_per_unit: 2, minimum_price: 150, unit_price: 150,
}

describe('catalog prices in generated and refined estimates', () => {
  it.each([[0, 0], [20, 150], [31, 150], [74.125, 150], [75, 150], [100, 200]])(
    'uses the same floor for both catalog representations at %s square feet',
    (quantity, expected) => {
      const line = { description: entry.name, quantity, unit: 'square feet', unit_price: 19, price_source: 'ai_estimate' as const }
      for (const mirror of [0, entry.minimum_price]) {
        const { sections } = anchorAndClampSections([{ title: 'Work', items: [line] }], [{ ...entry, unit_price: mirror }])
        expect(sections[0].items[0]).toMatchObject({ quantity, unit_price: 2, minimum_price: 150, price_source: 'price_book' })
        expect(computeEstimateTotals(sections, { taxRate: 0 }).grandTotal).toBe(expected)
        expect(minimumChargeLabel(sections[0].items[0], 'en')).toBe(
          quantity > 0 && quantity < 75 ? 'Service minimum applied' : null,
        )
      }
    }
  )

  it('applies line discount before computing the tax on a minimum charge', () => {
    const sections = [{ title: 'Work', items: [{ quantity: 31, unit_price: 2, minimum_price: 150, discount: 10 }] }]
    expect(computeEstimateTotals(sections, { taxRate: 0.10 })).toMatchObject({
      subtotal: 140, taxAmount: 14, grandTotal: 154,
    })
  })

  it('preserves financial fields from the current line during a summary edit and reports an explicit change', () => {
    const current: EditorItem = {
      id: 'line', description: 'Floor cleaning', quantity: 31, unit: 'sq ft', unit_price: 2,
      minimum_price: 150, discount: 10, taxable: false, tax_category: 'labor',
      total: 140, sort_order: 0, price_source: 'price_book',
    }
    const section = { id: 'room', title: 'Work', sort_order: 0, subtotal: 140, items: [current] }
    const echoed = { description: current.description, quantity: 31, unit: 'sq ft', unit_price: 2, price_source: 'price_book' as const }
    const result = mergeRefinement({ sections: [section], summary: 'Before' }, {
      summary: 'After', sections: [{ title: 'Work', items: [echoed] }],
    })
    expect(result.diff.changed).toEqual([])
    expect(result.mergedSections[0].items[0]).toMatchObject({
      minimum_price: 150, discount: 10, taxable: false, tax_category: 'labor', total: 140,
    })
    const updated = mergeRefinement({ sections: [section], summary: 'Before' }, {
      summary: 'Before', sections: [{ title: 'Work', items: [{ ...echoed, unit: 'job', discount: 0, taxable: true }] }],
    })
    expect(updated.diff.changed[0]).toMatchObject({
      oldUnit: 'sq ft', newUnit: 'job', oldTotal: 140, newTotal: 62, oldTaxable: false, newTaxable: true,
    })
    expect(updated.mergedSections[0].items[0].minimum_price).toBeNull()
  })
})
