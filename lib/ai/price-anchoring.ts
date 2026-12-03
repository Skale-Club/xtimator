/**
 * GUARD-02 — price-anchoring guardrails (pure helper, Plan 100-02).
 *
 * Server-side authority over AI-produced unit prices:
 *   - ANCHOR: a line item whose normalized description matches a price-book entry
 *     (exactly, or via the conservative fuzzy tiers below) has its `unit_price`
 *     OVERRIDDEN with the book price and `price_source` set to 'price_book' (the
 *     price book is authoritative over the model's number).
 *   - CLAMP: an unmatched `ai_estimate` item whose `unit_price` exceeds
 *     {@link UNIT_PRICE_CEILING} is clamped down to the ceiling. A zero price is
 *     KEPT (a $0 "included" line is legitimate).
 *   - PRECEDENCE: anchor before clamp — a matched item is anchored to the in-bounds
 *     book price and never clamped.
 *   - TENANT SCOPE: the helper reads ONLY the `priceBook` array it is given. The
 *     caller (generate-estimate.ts) passes the already companyId-scoped, currency-
 *     filtered book, so multi-tenant isolation is preserved at the boundary.
 *
 * Pure — no I/O, no companyId, no DB. A malformed price-book row is skipped, never
 * throws (anchoring/clamping is non-fatal and must never break generation).
 *
 * FUZZY MATCHING — why this is NOT a generic similarity-score threshold:
 *
 * Calibrating a character/word similarity score (Dice coefficient, Jaccard, edit
 * distance...) against realistic catalog pairs shows there is no threshold that
 * safely separates a real match from a dangerous one. A SUBSTITUTED word can score
 * HIGHER than a legitimately different phrasing: "Interior painting" vs "Exterior
 * painting" scores 0.875 on character-bigram Dice — higher than the genuine match
 * "Toilet installation" vs "Install toilet" (0.71) — and "2 bedroom cleaning" vs
 * "3 bedroom cleaning" scores 0.94. Any single threshold either misses good matches
 * or silently anchors a wrong (and often very different) price onto a real estimate.
 * The risk is not symmetric: a missed match just leaves an item at the AI's own
 * `ai_estimate` price (same as today); a false positive silently and confidently
 * charges the client the wrong number.
 *
 * Instead, {@link isReorderedOrExtendedMatch} only matches when one description's
 * words are a reordered subset/superset of the other's — i.e. words were only
 * REORDERED or purely ADDED/OMITTED, never SUBSTITUTED, and the added/omitted words
 * contain no digit (a digit difference almost always encodes a price-relevant size/
 * quantity/capacity variant, e.g. "(40 gal)" vs "(50 gal)"). A substituted word can
 * never satisfy a subset relationship, so this has no false-positive failure mode
 * for the substitution class that broke every threshold-based score above. It trades
 * some recall (stemming variants like "Lawn mowing"/"Lawn Mow" are not caught) for
 * that guarantee — an acceptable trade given the cost asymmetry above.
 */

import type { EstimateSectionOutput, LineItemOutput } from './types'
import { unitKey } from './units'
import { usdToCurrencyApprox } from '@/lib/estimate/pricing/price-bands'

/**
 * Documented sane per-unit USD ceiling. No legitimate single line-item unit price
 * in this domain exceeds $1,000,000; an `ai_estimate` price above this is treated
 * as a hallucination and clamped (not trusted).
 */
export const UNIT_PRICE_CEILING = 1_000_000

/**
 * Ignore presentation punctuation while retaining numeric separators in sizes.
 */
export function normalizeNameForMatch(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/(?<!\d)[.,]|[.,](?!\d)/g, '')
    .replace(/\s+/g, ' ')
}

/**
 * Second exact tier: the normalized name with ALL whitespace removed. Catches a
 * compound word split differently ("Dry wall repair" vs "Drywall repair") — a
 * boundary a token-based comparison can never bridge without a dictionary, since
 * "drywall" as one token and "dry"+"wall" as two never share a token. Still a
 * character-for-character match modulo spacing, so it carries the same safety as
 * the exact tier above (no substitution can pass this check).
 */
function normalizeCompact(name: string): string {
  return normalizeNameForMatch(name).replace(/\s+/g, '')
}

/** Split a normalized name into words, dropping stray punctuation-only tokens
 * (e.g. a lone "-" left over from "Exterior painting - trim"). */
function tokenize(normalized: string): string[] {
  return normalized.split(' ').filter((t) => /[a-z0-9]/.test(t))
}

function hasDigit(token: string): boolean {
  return /\d/.test(token)
}

/**
 * True when `a` and `b` describe the SAME multiset of words — reordered and/or
 * with words purely ADDED on one side (never substituted) — and no digit-bearing
 * token is among the ones added/removed. See the module doc comment for why this
 * replaces a generic similarity-score threshold. Symmetric: order of arguments
 * does not matter.
 */
export function isReorderedOrExtendedMatch(a: string, b: string): boolean {
  const tokensA = tokenize(a)
  const tokensB = tokenize(b)
  if (tokensA.length === 0 || tokensB.length === 0) return false

  const countsA = new Map<string, number>()
  for (const t of tokensA) countsA.set(t, (countsA.get(t) ?? 0) + 1)
  const countsB = new Map<string, number>()
  for (const t of tokensB) countsB.set(t, (countsB.get(t) ?? 0) + 1)

  let aHasExtra = false
  let bHasExtra = false
  for (const key of new Set([...countsA.keys(), ...countsB.keys()])) {
    const ca = countsA.get(key) ?? 0
    const cb = countsB.get(key) ?? 0
    if (ca === cb) continue
    // A digit-bearing token differing in count is a size/quantity/capacity
    // variant — never treat that as a safe pure addition.
    if (hasDigit(key)) return false
    if (ca > cb) aHasExtra = true
    else bHasExtra = true
  }
  // Extra tokens on BOTH sides means a word was substituted (A dropped some
  // words AND gained others), not purely reordered/extended — reject.
  return !(aHasExtra && bHasExtra)
}

/** A price-book row as anchoring reads it. Only `name` and `unit_price` are required (today's shape). */
export interface AnchorBookRow {
  name: string
  unit_price: number
  /** Unit in which the catalog rate was recorded. */
  unit?: string | null
  /** area_based / base_plus_addons rows keep unit_price 0 and price through the fields below. */
  pricing_type?: 'fixed' | 'area_based' | 'base_plus_addons' | string | null
  price_per_unit?: number | null
  minimum_price?: number | null
  base_price?: number | null
}

export interface AnchorOptions {
  /**
   * ESTIMATOR_PRICE_BANDS: the estimate's currency. The $1M per-unit clamp is a USD figure; with
   * this set it is converted with the approximate static table. Absent = the raw USD number.
   */
  currencyCode?: string
}

/** The per-unit clamp for `currencyCode` (approximate conversion; USD is unchanged). */
export function unitPriceCeilingFor(currencyCode: string | null | undefined): number {
  return usdToCurrencyApprox(UNIT_PRICE_CEILING, currencyCode)
}

/**
 * The price a book row anchors with, or null when it must not anchor.
 *
 * Fixed rows carry a unit rate. Measured rows carry their own rate and floor.
 * An add-on configuration needs an explicit selection in the editor.
 */
export function effectiveBookPrice(row: AnchorBookRow): number | null {
  if (row.pricing_type === 'area_based') {
    return typeof row.price_per_unit === 'number' && row.price_per_unit > 0 ? row.price_per_unit : null
  }
  if (row.pricing_type === 'base_plus_addons') return null
  return Number.isFinite(row.unit_price) ? row.unit_price : null
}

export function catalogLinePrice(row: AnchorBookRow, includeBaseOnly = false) {
  const unit_price = includeBaseOnly && row.pricing_type === 'base_plus_addons'
    ? row.base_price ?? row.unit_price
    : effectiveBookPrice(row)
  if (unit_price === null) return null
  return {
    unit_price,
    ...(row.pricing_type === 'area_based' && row.minimum_price ? { minimum_price: row.minimum_price } : {}),
  }
}

export function catalogPricingUnit(row: Pick<AnchorBookRow, 'unit' | 'pricing_type'>): string | null {
  if (row.pricing_type !== 'area_based') return row.unit ?? null
  const key = unitKey(row.unit)
  // The catalog's area form uses square feet. Explicit metric rates from older
  // data retain their unit and never match a square-foot quantity.
  return /^(m2|m²|sq m)$/.test(key) ? row.unit ?? 'sq ft' : 'sq ft'
}

function compatibleUnit(row: AnchorBookRow, item: LineItemOutput): boolean {
  const bookUnit = unitKey(catalogPricingUnit(row))
  const lineUnit = unitKey(item.unit)
  if (bookUnit) return lineUnit === bookUnit
  return row.pricing_type !== 'area_based' && (!lineUnit || lineUnit === 'each' || lineUnit === 'job')
}

export interface AnchorResult {
  sections: EstimateSectionOutput[]
  anchoredCount: number
  /** Subset of anchoredCount matched via the fuzzy tiers (compact/reordered),
   * not an exact normalized-name match. Additive telemetry only. */
  fuzzyAnchoredCount: number
  clampedCount: number
}

/**
 * Anchor matched items to the price book and clamp out-of-bounds `ai_estimate`
 * prices. Returns the rewritten sections plus the anchored/clamped counts for the
 * GUARD-03 discrepancy metric. Tenant scope lives at the boundary: only the passed
 * `priceBook` array is consulted.
 */
export function anchorAndClampSections(
  sections: EstimateSectionOutput[],
  priceBook: AnchorBookRow[],
  opts: AnchorOptions = {}
): AnchorResult {
  // Three lookup structures over the SAME companyId-scoped book, cheapest tier
  // first. Each row read is guarded so a malformed entry is skipped, never throws.
  type BookEntry = AnchorBookRow
  const bookByName = new Map<string, BookEntry[]>()
  const bookByCompactName = new Map<string, BookEntry[]>()
  const bookForFuzzy: Array<{ normalized: string; entry: BookEntry }> = [] // tier 3: reordered/extended

  for (const p of priceBook) {
    try {
      if (!p || typeof p.name !== 'string') continue
      const normalized = normalizeNameForMatch(p.name)
      bookByName.set(normalized, [...(bookByName.get(normalized) ?? []), p])
      const compact = normalizeCompact(p.name)
      bookByCompactName.set(compact, [...(bookByCompactName.get(compact) ?? []), p])
      bookForFuzzy.push({ normalized, entry: p })
    } catch {
      // Malformed row — skip it; anchoring must never break generation.
      continue
    }
  }

  let anchoredCount = 0
  let fuzzyAnchoredCount = 0
  let clampedCount = 0
  // USD unless the caller (flag on) passes a currency to convert the ceiling for.
  const ceiling = opts.currencyCode ? unitPriceCeilingFor(opts.currencyCode) : UNIT_PRICE_CEILING

  const mappedSections = sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      let hit: BookEntry | undefined
      let isFuzzyHit = false
      let catalogNeedsReview = false
      try {
        const normalizedDescription = normalizeNameForMatch(item.description)
        const compatible = (rows: BookEntry[]) =>
          rows.filter((row) => effectiveBookPrice(row) !== null && compatibleUnit(row, item))
        const exact = bookByName.get(normalizedDescription)
        const compact = bookByCompactName.get(normalizeCompact(item.description))
        const rows = compact ?? bookForFuzzy
          .filter((entry) => isReorderedOrExtendedMatch(normalizedDescription, entry.normalized))
          .map(({ entry }) => entry)
        const exactCandidates = compatible(exact ?? [])
        const candidates = exactCandidates.length ? exactCandidates : compatible(rows)
        if (candidates.length === 1) hit = candidates[0]
        isFuzzyHit = !!hit && !exact?.includes(hit)
        catalogNeedsReview = !hit && rows.length > 0
      } catch {
        hit = undefined
      }

      const price = hit && catalogLinePrice(hit)

      // ANCHOR (takes precedence over clamp).
      if (price) {
        anchoredCount++
        if (isFuzzyHit) fuzzyAnchoredCount++
        return {
          ...item,
          ...price,
          ...(price.unit_price === 0 ? { markup_pct: undefined } : {}),
          price_source: 'price_book' as const,
        }
      }

      // CLAMP — unmatched item beyond the sane ceiling. Zero/in-bounds kept as-is.
      if (item.unit_price > ceiling) {
        clampedCount++
        return { ...item, unit_price: ceiling, ...(catalogNeedsReview ? { confidence: 'low' as const } : {}) }
      }

      return catalogNeedsReview ? { ...item, confidence: 'low' as const } : item
    }),
  }))

  return { sections: mappedSections, anchoredCount, fuzzyAnchoredCount, clampedCount }
}
