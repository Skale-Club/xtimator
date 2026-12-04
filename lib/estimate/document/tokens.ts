// lib/estimate/document/tokens.ts
//
// ENGINE-02 — LETTER page geometry defined ONCE. react-pdf's <Page
// size="LETTER"> resolves 612x792pt (72dpi) internally; the webview's
// print-preview (PaginatedPreview) approximates the same page at 96dpi CSS
// px. This is the ONE place
// both numbers are derived from — no second hand-copied literal is allowed
// anywhere else (tests/unit/estimate/pt-px-conversion-source.test.ts
// enforces this via static grep).
export const PT_PER_PX = 72 / 96

/**
 * Switches drawn on the estimate's white paper. The paper forces a light
 * surface but the app theme may be dark, and the stock Switch then paints a
 * dark track with a near-black thumb (its dark-mode thumb uses --foreground,
 * which the paper sets to near-black). Pin light colors instead: light grey
 * track off, primary on, white thumb.
 */
export const PAPER_SWITCH_CLASS =
  'shadow-none data-[state=unchecked]:bg-zinc-300 dark:data-[state=unchecked]:bg-zinc-300 data-[state=checked]:bg-primary [&_[data-slot=switch-thumb]]:!bg-white [&_[data-slot=switch-thumb]]:shadow-sm'
export const PX_PER_PT = 96 / 72
export const LETTER_WIDTH_PT = 612
export const LETTER_HEIGHT_PT = 792
export const LETTER_WIDTH_PX = LETTER_WIDTH_PT * PX_PER_PT // 816
export const LETTER_HEIGHT_PX = LETTER_HEIGHT_PT * PX_PER_PT // 1056

// ENGINE-03 — per-template design tokens. Plain string/numeric values ONLY —
// never a StyleSheet or Tailwind-class object (Pattern 1: DOM and react-pdf
// are not interchangeable interpreters of a shared style object). Scoped
// this phase to the font-family pair, the one StyleSheet value cleanly
// shared-by-template-identity across both PDF renderers today.
import type { EstimateTemplateId } from '@/lib/estimate/templates/registry'

export interface EstimateDesignTokens {
  fontFamily: string
  fontFamilyBold: string
  /** The ESTIMATE title: Classic draws it one step heavier (Inter ExtraBold, 800). */
  fontFamilyTitle: string
  /** Correction 1 (183-RESEARCH.md) — Classic gives its title banner and
   *  section headers a solid backgroundColor: brandColor fill; Modern uses
   *  a hairline/accent-only treatment with NO fill, by design. Static per
   *  template — consumed by components/pdf/shared/pdf-section-block.tsx
   *  and the title-banner component (Plan 183-04) instead of each call
   *  site re-deciding which template it is. */
  solidHeaderFill: boolean
}

export const ESTIMATE_DESIGN_TOKENS: Record<EstimateTemplateId, EstimateDesignTokens> = {
  classic: { fontFamily: 'Inter', fontFamilyBold: 'Inter-Bold', fontFamilyTitle: 'Inter-ExtraBold', solidHeaderFill: true },
  // Modern moved off Lora to Inter on 2026-11-12 (owner: the serif read as old-fashioned).
  modern: { fontFamily: 'Inter', fontFamilyBold: 'Inter-Bold', fontFamilyTitle: 'Inter-ExtraBold', solidHeaderFill: false },
}

// Phase 184 Plan 01 (PGBRK-05) — font-metrics-derived line-height multiplier,
// keyed by the registered font family name (matches
// ESTIMATE_DESIGN_TOKENS[*].fontFamily/fontFamilyBold above, and
// lib/pdf/register-fonts.ts's Font.register family names). Derived via
// `(ascent - descent + lineGap) / unitsPerEm` per font, replicating
// @react-pdf/pdfkit's own internal lineHeight() formula
// (node_modules/@react-pdf/pdfkit/lib/pdfkit.js:37651-37657) — see
// .planning/phases/184-consolidated-pagination-engine/184-DRIFT-REPORT.md /
// 184-01-PLAN.md for the source computation against the real vendored TTFs.
// Used ONLY for tableCellText/sectionTitle (the 2 measurement-critical
// styles with NO prior explicit lineHeight) and their measurement recipes
// (Plan 184-03) — every OTHER measured field (summary, terms-card,
// info-grid, prepared-by) uses ESTIMATE_PAGE_GEOMETRY[template]
// .proseLineHeightMultiplier below, which mirrors termsText/infoValue's
// OWN already-explicit lineHeight (1.5 Classic / 1.6 Modern).
export const LINE_HEIGHT: Record<string, number> = {
  Inter: 1.21,
  'Inter-Bold': 1.21,
  'Inter-ExtraBold': 1.21, // same vertical metrics as Inter-Bold (ascent 1984, descent -494, lineGap 0, upm 2048)
  Lora: 1.28,
  'Lora-Bold': 1.28,
}

/** Phase 184 Plan 01 (ENGINE-02/PGBRK-05) — per-template page geometry, read
 * directly from the live estimate-pdf.tsx/estimate-pdf-modern.tsx
 * StyleSheets. The ONE source every later pagination plan reads instead of
 * re-deriving these numbers per-file. */
export interface EstimatePageGeometry {
  contentWidthPt: number
  topPaddingPt: number
  bottomPaddingPt: number
  colDescriptionWidthPt: number
  tableCellFontSizePt: number
  sectionTitleFontSizePt: number
  termsTextFontSizePt: number
  summaryFontSizePt: number
  /** termsText/infoValue's OWN already-explicit lineHeight (1.5 Classic,
   * 1.6 Modern) — used for every measured field OTHER than
   * tableCellText/sectionTitle (which use LINE_HEIGHT above instead). */
  proseLineHeightMultiplier: number
}

export const ESTIMATE_PAGE_GEOMETRY: Record<EstimateTemplateId, EstimatePageGeometry> = {
  classic: {
    contentWidthPt: 532, // 612 - 40*2 (estimate-pdf.tsx styles.page paddingHorizontal)
    topPaddingPt: 40,
    bottomPaddingPt: 60,
    colDescriptionWidthPt: 532 * 0.4, // matches styles.colDescription: { width: '40%' }
    tableCellFontSizePt: 9,
    sectionTitleFontSizePt: 11,
    termsTextFontSizePt: 9,
    summaryFontSizePt: 9,
    proseLineHeightMultiplier: 1.5,
  },
  modern: {
    contentWidthPt: 508, // 612 - 52*2 (estimate-pdf-modern.tsx styles.page paddingHorizontal)
    topPaddingPt: 52,
    bottomPaddingPt: 68,
    colDescriptionWidthPt: 508 * 0.4, // matches styles.colDescription: { width: '40%' }
    tableCellFontSizePt: 9.5,
    sectionTitleFontSizePt: 11,
    termsTextFontSizePt: 9,
    summaryFontSizePt: 9,
    proseLineHeightMultiplier: 1.6,
  },
}

// Plan-checker blocker 1 (184-01-PLAN.md revision note) — relocated here
// from components/pdf/shared/pdf-photo-grid.tsx so the client-safe
// pagination core (lib/estimate/pagination/blocks-from-model.ts, Plan
// 184-03) never has to import from components/pdf/* — both that file AND
// pdf-photo-grid.tsx (Plan 184-04) import this same function instead of
// each re-deriving the tile/gap chunking formula.
//
// PHOTO_TILE_WIDTH_PT is the NOMINAL (minimum) tile width: it only decides how
// many tiles fit per row (photosPerRow). The tile actually DRAWN is stretched so
// each row spans the whole content width — see photoTileWidthPt below. Using the
// nominal width alone left a dead strip on the right of every row (Classic
// 532pt content = 3 x 150 + 2 x 8 = 466pt drawn).
export const PHOTO_TILE_WIDTH_PT = 150
export const PHOTO_TILE_GAP_PT = 8
export function photosPerRow(contentWidthPt: number): number {
  return Math.floor(contentWidthPt / (PHOTO_TILE_WIDTH_PT + PHOTO_TILE_GAP_PT))
}

/** The on-page edge (pt) of one SQUARE photo tile for a template whose content
 *  box is `contentWidthPt` wide: a full row of `photosPerRow` tiles separated by
 *  PHOTO_TILE_GAP_PT spans the content width exactly. Classic 532 -> 172,
 *  Modern 508 -> 164. components/pdf/shared/pdf-photo-grid.tsx draws this size
 *  and blocks-from-model.ts charges it as the photo-row height — one function,
 *  so measure and render cannot disagree. */
export function photoTileWidthPt(contentWidthPt: number): number {
  const perRow = Math.max(1, photosPerRow(contentWidthPt))
  return (contentWidthPt - PHOTO_TILE_GAP_PT * (perRow - 1)) / perRow
}

/** The LARGEST tile any template draws. lib/pdf/resolve-pdf-photos.ts runs
 *  before a template is chosen for the pixels it embeds, so it downscales to
 *  this edge (>= every template's photoTileWidthPt) and never up-samples. */
export const PHOTO_TILE_MAX_WIDTH_PT = Math.max(
  ...Object.values(ESTIMATE_PAGE_GEOMETRY).map((geometry) => photoTileWidthPt(geometry.contentWidthPt))
)

/** Classic-only inner box of a terms / signature card (the brand-tint card):
 *  inner padding on every side, a small corner radius, and the gap between two
 *  consecutive cards. Modern's cards are fill-free and keep their original
 *  box-less layout, so Modern never reads this. Consumed by
 *  components/pdf/estimate-pdf.tsx (passed to PdfTermsCard / PdfSignatureBlock)
 *  AND lib/estimate/pagination/blocks-from-model.ts (the card's measured
 *  height and text width) — change it here and both follow. */
export const CLASSIC_CARD_BOX = { paddingPt: 10, radiusPt: 4, marginBottomPt: 8 } as const

// The signature pad exports a 600 × 160 bitmap. Reserve its full-width
// frame before pagination so the signer and date stay on the same sheet.
export const CLASSIC_SIGNATURE_WIDTH_PT = ESTIMATE_PAGE_GEOMETRY.classic.contentWidthPt - 2 * CLASSIC_CARD_BOX.paddingPt
export const CLASSIC_SIGNATURE_HEIGHT_PT = CLASSIC_SIGNATURE_WIDTH_PT * (160 / 600)

// Phase 186 Plan 02 (POLISH-01) — the ONE shared, guarded source for the
// subtle brand-tint background behind terms/signature cards. Both the
// Classic webview (estimate-document.tsx) and the Classic PDF
// (estimate-pdf.tsx's PdfTermsCard/PdfSignatureBlock call sites) derive
// this color from here — never two independently hand-typed hex-alpha
// literals or validity guards (ROADMAP Phase 186 success criterion #2).
// Modern stays fill-free by design (ESTIMATE_DESIGN_TOKENS.modern
// .solidHeaderFill: false) and simply never calls this helper.
export const CARD_TINT_ALPHA_HEX = '0D' // ~5% opacity, appended as a hex-alpha suffix
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

/** Returns `${brandColor}${CARD_TINT_ALPHA_HEX}` when `brandColor` is a
 * well-formed 6-digit hex string, otherwise `undefined` — so a malformed or
 * missing brandColor (bad tenant data) safely omits the fill entirely
 * (backgroundColor/cardFill unset) rather than rendering a garbage color
 * value. Defensively typed-safe against non-string input even though the
 * declared param type is `string`. */
export function cardTintFill(brandColor: string): string | undefined {
  if (typeof brandColor !== 'string' || !HEX_COLOR_RE.test(brandColor)) return undefined
  return `${brandColor}${CARD_TINT_ALPHA_HEX}`
}

/** The Payment box (deposit + balance due, apart from the price) in the PDF
 *  and the paginated preview. Read by components/pdf/shared/pdf-totals-block.tsx,
 *  components/workspace/estimate/preview-template/payment-box.tsx and
 *  lib/estimate/pagination/blocks-from-model.ts (its height) — change it here
 *  and all follow. The web document and share page draw the same box in
 *  Tailwind (estimate-document.tsx, estimate-document-modern.tsx).
 *
 *  Its two rows are tighter than a totals row and have no rule (the fill
 *  groups them), so the box costs about what the two old ruled rows did and a
 *  one-page estimate stays on one page. */
export const PAYMENT_BOX = {
  classic: { marginTopPt: 6, paddingVerticalPt: 3, paddingHorizontalPt: 6, radiusPt: 4, titleFontSizePt: 7, titleMarginBottomPt: 2, titleLetterSpacingPt: 0.6, rowPaddingVerticalPt: 2, rowFontSizePt: 10, fill: '#f4f4f5' },
  modern: { marginTopPt: 12, paddingVerticalPt: 3, paddingHorizontalPt: 6, radiusPt: 4, titleFontSizePt: 7, titleMarginBottomPt: 2, titleLetterSpacingPt: 0.6, rowPaddingVerticalPt: 3, rowFontSizePt: 10, fill: '#f4f4f5' },
} as const satisfies Record<EstimateTemplateId, unknown>

/** Full height of the Payment box: margin above, vertical padding, the title
 *  line and its two rows (deposit, balance due; regular and bold share the
 *  family's line height). */
export function paymentBoxHeightPt(template: EstimateTemplateId): number {
  const box = PAYMENT_BOX[template]
  const tokens = ESTIMATE_DESIGN_TOKENS[template]
  const row = box.rowPaddingVerticalPt * 2 + box.rowFontSizePt * LINE_HEIGHT[tokens.fontFamily]
  return (
    box.marginTopPt +
    box.paddingVerticalPt * 2 +
    box.titleFontSizePt * LINE_HEIGHT[tokens.fontFamilyBold] +
    box.titleMarginBottomPt +
    row * 2
  )
}

/** Modern (2026-11-12 redesign) layout numbers shared by the PDF
 *  (estimate-pdf-modern.tsx + shared pdf-* blocks), the paginated preview
 *  (preview-template/modern.tsx) and the pagination literals
 *  (blocks-from-model.ts) — change one here and all follow.
 *   - title row: "Estimate" at titleFontSizePt on the left, the estimate
 *     number (docIdNumberFontSizePt) over the date (docIdDateFontSizePt) on the
 *     right; the right column is exactly as tall as the title line (11 + 9 =
 *     20pt of text), so the row height is the title line.
 *   - sectionSubtotalWidthPt: the section subtotal sits on the section title's
 *     line, in a right column this wide; the title wraps at the rest.
 *   - total: one row under a brand rule — label left, amount right. */
export const MODERN_LAYOUT = {
  titleFontSizePt: 20,
  titleMarginBottomPt: 6,
  titleRuleWidthPt: 2,
  titleRuleMarginBottomPt: 24,
  docIdNumberFontSizePt: 11,
  docIdDateFontSizePt: 9,
  sectionSubtotalWidthPt: 90,
  totalMarginTopPt: 8,
  totalRuleWidthPt: 2,
  totalPaddingTopPt: 8,
  totalValueFontSizePt: 22,
  totalLabelFontSizePt: 9,
} as const

/** Modern palette (AA contrast on white for every text color). */
export const MODERN_COLORS = {
  ink: '#18181b',
  body: '#27272a',
  secondary: '#52525b',
  label: '#71717a',
  rule: '#e4e4e7',
} as const
