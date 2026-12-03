import type { DocumentItem } from './model'
import { lineGrossAmount } from '@/lib/estimate/compute-totals'

const LABELS = {
  en: 'Service minimum applied',
  pt: 'Mínimo do serviço aplicado',
  es: 'Se aplicó el mínimo del servicio',
}

export function minimumChargeLabel(
  item: Pick<DocumentItem, 'quantity' | 'unit_price' | 'minimum_price'>,
  language: keyof typeof LABELS | null | undefined,
): string | null {
  if (!item.minimum_price || item.quantity <= 0) return null
  const measured = lineGrossAmount(item.quantity, item.unit_price)
  return item.minimum_price > measured ? LABELS[language ?? 'en'] : null
}

export function documentLineDescription(item: DocumentItem, language: keyof typeof LABELS | null | undefined) {
  const minimum = minimumChargeLabel(item, language)
  return minimum ? `${item.description} (${minimum})` : item.description
}
