import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { EstimateDocument } from '@/components/workspace/estimate/estimate-document'
import { PaginatedPreview } from '@/components/workspace/estimate/paginated-preview'
import EstimatePDF from '@/components/pdf/estimate-pdf'
import { PdfSectionRows } from '@/components/pdf/shared/pdf-section-block'
import { useEstimateReducer } from '@/components/workspace/estimate/use-estimate-reducer'
import type { DocumentCompany, DocumentSection, EstimateDocumentData } from '@/lib/estimate/document/model'
import { buildFixtureEstimate, FIXTURE_COMPANY, toFixtureDocumentData } from './fixtures/document-fixtures'
import { buildPagesForFixture } from '../pdf/_pages-for-fixture'

afterEach(cleanup)

const item = {
  id: 'item', description: 'Floor cleaning', quantity: 31, unit: 'sq ft',
  unit_price: 2, minimum_price: 150, total: 150, sort_order: 0,
}
const sections: DocumentSection[] = [{ id: 'section', title: 'Flooring', subtotal: 150, items: [item] }]
const estimate = buildFixtureEstimate({
  sections, subtotal: 150, total: 150, tax_rate: 0, tax_amount: 0,
  discount_type: null, discount_value: 0, discount_amount: 0,
  deposit_type: 'none', deposit_value: null, balance_due: 150,
})
const data = toFixtureDocumentData(estimate) as unknown as EstimateDocumentData
const company = FIXTURE_COMPANY as unknown as DocumentCompany
const pages = buildPagesForFixture(estimate, company, 'classic')
const props = {
  company, data, client: null, projectName: 'Flooring', projectType: null,
  estimateVersion: 1, estimateCreatedAt: '2026-12-03T00:00:00Z', language: 'en' as const,
}

it('applies a catalog minimum in the editor and clears it on an explicit rate override', () => {
  const { result } = renderHook(() => useEstimateReducer(
    estimate as unknown as Parameters<typeof useEstimateReducer>[0],
  ))
  const ids = { itemId: 'item', sectionId: 'section' }
  act(() => result.current[1]({
    type: 'APPLY_PRICE_BOOK_ITEM', ...ids, item: {
      name: 'Floor cleaning', unit: null, unit_price: 150,
      price_per_unit: 2, minimum_price: 150, pricing_type: 'area_based',
    },
  }))
  expect(result.current[0].sections[0].items[0]).toMatchObject({ quantity: 31, unit_price: 2, total: 150 })
  act(() => result.current[1]({ type: 'UPDATE_ITEM', ...ids, field: 'quantity', value: 100 }))
  expect(result.current[0].total).toBe(200)
  act(() => result.current[1]({ type: 'UPDATE_ITEM', ...ids, field: 'unit_price', value: 1 }))
  expect(result.current[0].sections[0].items[0]).toMatchObject({ minimum_price: null, unit_price: 1, total: 100 })
})

it('shows the applied floor and stored amount in Width, Page and the shared Classic document', () => {
  for (const tree of [
    <EstimateDocument mode="edit" dispatch={vi.fn()} {...props} />,
    <PaginatedPreview pages={pages} templateId="classic" {...props} />,
    <EstimateDocument mode="view" {...props} />,
  ]) {
    const { container, unmount } = render(tree)
    expect(container.textContent).toContain('Service minimum applied')
    expect(container.textContent).toContain('$150.00')
    expect(container.textContent).not.toContain('$3,000')
    unmount()
  }
})

it('prints the same floor, measured rate and total and renders a real PDF', async () => {
  const row = PdfSectionRows({
    sectionId: 'section', items: [item], startIndex: 0,
    fmt: (value) => `$${value.toFixed(2)}`,
    styles: {} as Parameters<typeof PdfSectionRows>[0]['styles'],
  })
  const serialized = JSON.stringify(row)
  expect(serialized).toContain('Floor cleaning (Service minimum applied)')
  expect(serialized).toContain('$2.00')
  expect(serialized).toContain('$150.00')
  const buffer = await renderToBuffer(createElement(EstimatePDF, {
    estimate: estimate as unknown as Parameters<typeof EstimatePDF>[0]['estimate'],
    company, client: null, projectName: 'Flooring',
    projectType: null, language: 'en', pages,
  }) as never)
  expect(buffer.subarray(0, 5).toString()).toBe('%PDF-')
})
