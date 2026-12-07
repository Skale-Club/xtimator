import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EstimateDocument, type EstimateDocumentData } from '@/components/workspace/estimate/estimate-document'
import { ItemSummaryRow } from '@/components/workspace/estimate/item-card-mobile'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }))
vi.mock('@/lib/actions/project', () => ({
  linkProjectToClient: vi.fn(),
  unlinkProjectFromClient: vi.fn(),
}))
vi.mock('@/lib/i18n/use-translation', () => ({
  useTranslation: () => ({ t: (s: string) => s, language: 'en' }),
}))

afterEach(() => vi.unstubAllGlobals())

const item = {
  id: 'i1', description: 'Clean stairwell', quantity: 2, unit: 'visit',
  unit_price: 125, discount: 10, taxable: true, total: 240,
}
const data: EstimateDocumentData = {
  summary: 'Weekly cleaning', notes: 'Access via the side door', timeline: null,
  payment_terms: null, warranty_terms: null, discount_type: 'fixed', discount_value: 5,
  discount_amount: 5, tax_rate: 0.05, tax_amount: 11.75, subtotal: 240, total: 246.75,
  deposit_type: 'amount', deposit_value: 50, deposit: 50, balance_due: 196.75,
  currency_code: 'USD', sections: [{ id: 's1', title: 'Cleaning', subtotal: 240, items: [item] }],
  estimate_date: '2026-11-06', estimate_number: 'SK-1049', presentation_settings: null,
}
const props = {
  data,
  client: null,
  projectName: 'Office cleaning',
  projectType: null,
  estimateVersion: 1,
  estimateSeq: 1049,
  estimateCreatedAt: '2026-11-06T00:00:00Z',
  projectId: 'p1',
}
const pencilSelector = '[data-edit-pencil][aria-hidden="true"]'

// The pencil is the control's DOM neighbour but sits AFTER it on screen:
// EditPencil carries order-last, so a flex row puts it at the end.
function expectLeadingPencil(control: HTMLElement) {
  const pencil = control.previousElementSibling
  expect(pencil?.matches(pencilSelector)).toBe(true)
  expect(pencil?.getAttribute('class')).toMatch(/order-(last|\d)/)
}

describe('width document edit affordances', () => {
  it('marks the text and numeric fields with trailing decorative pencils and still dispatches edits', () => {
    const dispatch = vi.fn()
    render(<EstimateDocument {...props} mode="edit" dispatch={dispatch} onRenameProject={vi.fn()} />)

    const summary = screen.getByLabelText('Summary')
    expectLeadingPencil(summary)
    fireEvent.change(summary, { target: { value: 'Monthly cleaning' } })
    expect(dispatch).toHaveBeenCalledWith({ type: 'UPDATE_FIELD', field: 'summary', value: 'Monthly cleaning' })

    expectLeadingPencil(screen.getByLabelText('Section title'))
    expectLeadingPencil(screen.getByLabelText('Estimate #'))
    expectLeadingPencil(screen.getByPlaceholderText('Item description'))
    expectLeadingPencil(screen.getByLabelText('Notes'))
    expect(screen.getByRole('combobox', { name: 'Unit' }).firstElementChild?.matches(pencilSelector)).toBe(true)
    expect(screen.getByRole('button', { name: /^Nov.*6.*2026$/ }).firstElementChild?.matches(pencilSelector)).toBe(true)
    expect(screen.getByRole('button', { name: 'Link a client' }).closest('p')?.textContent).toBe('No client linked')

    const quantity = screen.getByRole('spinbutton', { name: 'Qty' })
    expectLeadingPencil(quantity)
    fireEvent.change(quantity, { target: { value: '3' } })
    expect(dispatch).toHaveBeenCalledWith({
      type: 'UPDATE_ITEM', sectionId: 's1', itemId: 'i1', field: 'quantity', value: 3,
    })

    const taxValue = within(screen.getByTestId('totals-tax-row')).getByRole('textbox', { name: 'Tax' })
    expectLeadingPencil(taxValue)
    const discount = within(screen.getByTestId('totals-discount-row'))
    expectLeadingPencil(discount.getByRole('textbox', { name: 'Discount' }))
    expect(discount.getByRole('button', { name: '$ → %' }).firstElementChild?.matches(pencilSelector)).toBe(true)
    const deposit = within(screen.getByTestId('totals-deposit-row'))
    expectLeadingPencil(deposit.getByRole('textbox', { name: 'Deposit' }))
    expect(deposit.getByRole('button', { name: '$ → %' }).firstElementChild?.matches(pencilSelector)).toBe(true)

    // The pencil is glued to the last word of the name, inside the same line.
    const projectName = screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Office cleaning')
    const lastWord = screen.getByText('cleaning', { selector: 'p > span' })
    expect(lastWord.lastElementChild?.matches(pencilSelector)).toBe(true)
    fireEvent.click(projectName)
    expectLeadingPencil(screen.getByRole('textbox', { name: 'Project name' }))
  })

  it('keeps pencils out of view mode and the read-only editor', () => {
    const { container, rerender } = render(<EstimateDocument {...props} mode="view" />)
    expect(container.querySelector(pencilSelector)).toBeNull()
    rerender(<EstimateDocument {...props} mode="edit" dispatch={vi.fn()} isReadOnly />)
    expect(container.querySelector(pencilSelector)).toBeNull()
  })

  it('opens a mobile item from its marked row and keeps the sheet fields editable', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(max-width: 639px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))
    const dispatch = vi.fn()
    render(<EstimateDocument {...props} mode="edit" dispatch={dispatch} />)

    const row = screen.getByRole('button', { name: /^Edit item:\s*Clean stairwell/ })
    expectLeadingPencil(within(row).getByText(item.description))
    fireEvent.click(row)
    const sheet = await screen.findByTestId('item-editor-sheet')
    expect(sheet.getAttribute('data-side')).toBe('bottom')
    expectLeadingPencil(within(sheet).getByRole('textbox', { name: 'Description' }))
    expectLeadingPencil(within(sheet).getByRole('spinbutton', { name: 'Quantity' }))
    expectLeadingPencil(sheet.querySelector<HTMLInputElement>('input[name="unit_price"]')!.parentElement!)

    fireEvent.click(within(sheet).getByRole('radio', { name: 'Other' }))
    expectLeadingPencil(within(sheet).getByRole('textbox', { name: 'Custom unit' }))
    expect(within(sheet).getByRole('button', { name: 'More options' }).getAttribute('aria-expanded')).toBe('true')
    const tax = within(sheet).getByRole('switch', { name: 'Charge tax' })
    expectLeadingPencil(tax)
    expectLeadingPencil(sheet.querySelector<HTMLInputElement>('input[name="discount"]')!.parentElement!)
    fireEvent.click(tax)
    expect(dispatch).toHaveBeenCalledWith({
      type: 'UPDATE_ITEM', sectionId: 's1', itemId: 'i1', field: 'taxable', value: false,
    })
    expect(within(sheet).getByTestId('item-editor-total').parentElement?.querySelector(pencilSelector)).toBeNull()
  })

  it('omits the pencil from a disabled mobile item row', () => {
    const { container } = render(<ItemSummaryRow item={item} />)
    expect(container.querySelector(pencilSelector)).toBeNull()
  })
})
