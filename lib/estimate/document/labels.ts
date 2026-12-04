// lib/estimate/document/labels.ts
//
// ENGINE-01 — ONE label record for all 4 renderers. Superset union (Pattern 2):
// contains every key any of the 4 current per-surface label maps use. Each
// consumer destructures only the keys it renders — unused keys are zero-cost.
// Do NOT trim this per-consumer (see estimate-document-modern.tsx's own
// comment on why the trimmed-subset approach was tried once and abandoned).

import type { EstimateLanguage } from '@/lib/i18n/resolve-estimate-language'

export interface DocumentLabels {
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
  /** READ-ONLY surfaces (PDF, web view, WhatsApp): "Deposit required" — reads as an amount
   *  owed up front, not a discount. `deposit` stays the editor's <select> label. */
  depositRequired: string
  depositNone: string
  depositPct: string
  depositAmount: string
  balanceDue: string
  /** Title of the box that holds the deposit and the balance due, apart from
   *  the price (editor and every client-facing rendering). */
  payment: string
  tax: string
  grandTotal: string
  paymentTerms: string
  timeline: string
  warranty: string
  notes: string
  date: string
  estimateNum: string
  /** SEED-056 (D4): header line printed when the valid_until block is on. */
  validUntil: string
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
  /** PDF-only (from PDF_LABELS) — used by the footer "Page N of M" render. */
  page: string
  of: string
  /** PDF-only (from PDF_LABELS) — the "Prepared by" block. */
  preparedBy: string
  /** PDFPAR-02 — signature block: signer name label ("Signed by"). */
  signedBy: string
  /** Phase 185 (PGMODE-02/03) — the company-level "Estimate Terms" card title. */
  estimateTerms: string
  /** Row-kebab menu items (edit-mode item row). */
  addDiscount: string
  removeDiscount: string
  deleteLine: string
  /** Section-header kebab menu item + both kebabs' aria-labels. */
  deleteSection: string
  rowActions: string
  sectionActions: string
  /** Suffix appended to a section title on the page that CONTINUES that
   *  section's item rows from the previous page (PDF + paginated preview). */
  continued: string
  /** Signature certificate page (last page of a signed estimate's PDF). */
  certTitle: string
  certIntro: string
  certHistoricalAttachments: string
  certEmail: string
  certNotProvided: string
  certSignedOn: string
  certIpAddress: string
  certNotRecorded: string
  certDevice: string
  certAmountSigned: string
  certSignature: string
  certIntegrity: string
  certIntegrityVerified: string
  certIntegrityMismatch: string
  certIntegrityUnavailable: string
  certFingerprint: string
  /** Small line under the hash on the certificate page. */
  certFingerprintNote: string
  certConsent: string
}

export const LABELS: Record<EstimateLanguage, DocumentLabels> = {
  en: {
    estimate: 'ESTIMATE', project: 'Project', billTo: 'Bill To', summary: 'Summary',
    description: 'Description', qty: 'Qty', unit: 'Unit', unitPrice: 'Unit Price',
    lineDiscount: 'Disc.', taxable: 'Tax', total: 'Total', sectionSubtotal: 'Section Subtotal',
    subtotal: 'Subtotal', discount: 'Discount', discountNone: 'None', discountPct: '% off',
    discountFixed: 'Fixed', deposit: 'Deposit', depositRequired: 'Deposit required', depositNone: 'None', depositPct: '%',
    depositAmount: 'Amount', balanceDue: 'Balance Due', payment: 'Payment', tax: 'Tax', grandTotal: 'Total',
    paymentTerms: 'Payment Terms', timeline: 'Timeline', warranty: 'Warranty', notes: 'Notes',
    date: 'Date', estimateNum: 'Estimate #', validUntil: 'Valid until', noClient: 'No client linked', addItem: 'Add item',
    addSection: 'Add section', addDetails: 'Add details', summaryPlaceholder: 'Estimate summary…',
    termsPlaceholder: 'Enter details…', searchPriceBook: 'Search price book…', noMatches: 'No matches',
    customized: 'Customized', usingDefault: 'Default', resetToDefault: 'Reset to default',
    photos: 'Photos', page: 'Page', of: 'of', preparedBy: 'Prepared by',
    signedBy: 'Signed by', estimateTerms: 'Estimate Terms',
    addDiscount: 'Add discount', removeDiscount: 'Remove discount', deleteLine: 'Delete line',
    deleteSection: 'Delete section', rowActions: 'Line actions', sectionActions: 'Section actions',
    continued: '(cont.)',
    certTitle: 'Signature certificate', certIntro: 'This page records how and when this estimate was signed online.',
    certHistoricalAttachments: 'Photo evidence was unavailable when this signature was recorded. Photos in this copy reflect the current gallery.',
    certEmail: 'Email', certNotProvided: 'Not provided', certSignedOn: 'Signed on', certIpAddress: 'IP address',
    certNotRecorded: 'Not recorded', certDevice: 'Device', certAmountSigned: 'Amount signed', certSignature: 'Signature',
    certIntegrity: 'Integrity', certIntegrityVerified: 'Stored snapshot matches its fingerprint',
    certIntegrityMismatch: 'Stored content does not match its fingerprint', certIntegrityUnavailable: 'Fingerprint not available',
    certFingerprint: 'Fingerprint', certFingerprintNote: 'SHA-256 of the signed content', certConsent: 'Consent shown',
  },
  pt: {
    estimate: 'ORÇAMENTO', project: 'Projeto', billTo: 'Faturar Para', summary: 'Resumo',
    description: 'Descrição', qty: 'Qtd', unit: 'Unidade', unitPrice: 'Preço Unitário',
    lineDiscount: 'Desc.', taxable: 'Imposto', total: 'Total', sectionSubtotal: 'Subtotal da Seção',
    subtotal: 'Subtotal', discount: 'Desconto', discountNone: 'Nenhum', discountPct: '% off',
    discountFixed: 'Fixo', deposit: 'Entrada', depositRequired: 'Valor de entrada', depositNone: 'Nenhum', depositPct: '%',
    depositAmount: 'Valor', balanceDue: 'Saldo Devedor', payment: 'Pagamento', tax: 'Imposto', grandTotal: 'Total',
    paymentTerms: 'Condições de Pagamento', timeline: 'Prazo', warranty: 'Garantia', notes: 'Observações',
    date: 'Data', estimateNum: 'Orçamento Nº ', validUntil: 'Válido até', noClient: 'Nenhum cliente vinculado', addItem: 'Adicionar item',
    addSection: 'Adicionar seção', addDetails: 'Adicionar detalhes', summaryPlaceholder: 'Resumo do orçamento…',
    termsPlaceholder: 'Insira os detalhes…', searchPriceBook: 'Buscar no catálogo…', noMatches: 'Sem resultados',
    customized: 'Personalizado', usingDefault: 'Padrão', resetToDefault: 'Restaurar padrão',
    photos: 'Fotos', page: 'Página', of: 'de', preparedBy: 'Preparado por',
    signedBy: 'Assinado por', estimateTerms: 'Termos do Orçamento',
    addDiscount: 'Adicionar desconto', removeDiscount: 'Remover desconto', deleteLine: 'Excluir linha',
    deleteSection: 'Excluir seção', rowActions: 'Ações da linha', sectionActions: 'Ações da seção',
    continued: '(cont.)',
    certTitle: 'Certificado de assinatura', certIntro: 'Esta página registra como e quando este orçamento foi assinado online.',
    certHistoricalAttachments: 'O registro desta assinatura não inclui evidências das fotos. As fotos desta cópia refletem a galeria atual.',
    certEmail: 'E-mail', certNotProvided: 'Não informado', certSignedOn: 'Assinado em', certIpAddress: 'Endereço IP',
    certNotRecorded: 'Não registrado', certDevice: 'Dispositivo', certAmountSigned: 'Valor assinado', certSignature: 'Assinatura',
    certIntegrity: 'Integridade', certIntegrityVerified: 'A cópia armazenada corresponde à sua impressão digital',
    certIntegrityMismatch: 'O conteúdo armazenado não corresponde à sua impressão digital', certIntegrityUnavailable: 'Impressão digital indisponível',
    certFingerprint: 'Impressão digital', certFingerprintNote: 'SHA-256 do conteúdo assinado', certConsent: 'Consentimento exibido',
  },
  es: {
    estimate: 'PRESUPUESTO', project: 'Proyecto', billTo: 'Facturar A', summary: 'Resumen',
    description: 'Descripción', qty: 'Cant', unit: 'Unidad', unitPrice: 'Precio Unitario',
    lineDiscount: 'Desc.', taxable: 'Impuesto', total: 'Total', sectionSubtotal: 'Subtotal de Sección',
    subtotal: 'Subtotal', discount: 'Descuento', discountNone: 'Ninguno', discountPct: '% off',
    discountFixed: 'Fijo', deposit: 'Depósito', depositRequired: 'Depósito requerido', depositNone: 'Ninguno', depositPct: '%',
    depositAmount: 'Monto', balanceDue: 'Saldo Pendiente', payment: 'Pago', tax: 'Impuesto', grandTotal: 'Total',
    paymentTerms: 'Términos de Pago', timeline: 'Plazo', warranty: 'Garantía', notes: 'Notas',
    date: 'Fecha', estimateNum: 'Presupuesto Nº ', validUntil: 'Válido hasta', noClient: 'Sin cliente vinculado', addItem: 'Agregar ítem',
    addSection: 'Agregar sección', addDetails: 'Agregar detalles', summaryPlaceholder: 'Resumen del presupuesto…',
    termsPlaceholder: 'Ingrese los detalles…', searchPriceBook: 'Buscar en catálogo…', noMatches: 'Sin resultados',
    customized: 'Personalizado', usingDefault: 'Predeterminado', resetToDefault: 'Restablecer',
    photos: 'Fotos', page: 'Página', of: 'de', preparedBy: 'Preparado por',
    signedBy: 'Firmado por', estimateTerms: 'Términos del Presupuesto',
    addDiscount: 'Agregar descuento', removeDiscount: 'Quitar descuento', deleteLine: 'Eliminar línea',
    deleteSection: 'Eliminar sección', rowActions: 'Acciones de línea', sectionActions: 'Acciones de sección',
    continued: '(cont.)',
    certTitle: 'Certificado de firma', certIntro: 'Esta página registra cómo y cuándo se firmó este presupuesto en línea.',
    certHistoricalAttachments: 'El registro de esta firma no incluye evidencia de las fotos. Las fotos de esta copia reflejan la galería actual.',
    certEmail: 'Correo electrónico', certNotProvided: 'No proporcionado', certSignedOn: 'Firmado el', certIpAddress: 'Dirección IP',
    certNotRecorded: 'No registrado', certDevice: 'Dispositivo', certAmountSigned: 'Monto firmado', certSignature: 'Firma',
    certIntegrity: 'Integridad', certIntegrityVerified: 'La copia almacenada coincide con su huella digital',
    certIntegrityMismatch: 'El contenido almacenado no coincide con su huella digital', certIntegrityUnavailable: 'Huella digital no disponible',
    certFingerprint: 'Huella digital', certFingerprintNote: 'SHA-256 del contenido firmado', certConsent: 'Consentimiento mostrado',
  },
}

/** Text-based language indicator for the PDF header chip (SVG flags not
 * supported by @react-pdf/renderer). Today lives only in the two PDF files —
 * moved here so any future consumer (e.g. a paginated web preview) can share it. */
export const LANG_INDICATOR: Record<EstimateLanguage, string> = {
  en: 'EN',
  pt: 'PT',
  es: 'ES',
}
