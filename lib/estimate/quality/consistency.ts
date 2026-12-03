/**
 * lib/estimate/quality/consistency.ts
 *
 * AIREL-04 (audit finding C4) — deterministic, channel-neutral post-generation
 * consistency checks. Closes the "only quality gate is total>0 && has-items" gap:
 * a confidently-wrong, internally-inconsistent estimate must not silently persist.
 *
 * Three checks, all deterministic and NEVER-THROW (mirrors vagueness.ts's ENGINE-01
 * discipline — this module imports NOTHING channel-specific and reads no env):
 *   - EXACT-DUPLICATE COLLAPSE: two line items with the same normalized description +
 *     quantity and financial terms within the same section are the same
 *     line repeated — keep the FIRST occurrence, drop the rest, and log what was
 *     dropped. A near-duplicate with a DIFFERENT price is a legitimately distinct line
 *     (e.g. two different-sized fixtures) and is never collapsed.
 *   - QTY-0-WITH-PRICE FLAG: a line with quantity 0 but unit_price > 0 is suspicious
 *     (a priced line that contributes zero to the total) — flagged for observability,
 *     NEVER mutated. The item persists exactly as given.
 *   - TOTAL-OVER-CEILING VERDICT: the caller supplies the already server-computed
 *     grand total and a ceiling (resolved from env by the CALLER, not here, to keep
 *     this module pure/testable) — `overCeiling` is a simple `computedTotal > ceiling`
 *     comparison, surfaced as a flag too so callers can log/route on `flags` alone.
 *
 * Pure — no I/O, no async, no throw. Degenerate input (null/undefined sections or
 * items, missing fields) degrades gracefully rather than crashing generation.
 */

export interface ConsistencyItem {
  description: string
  quantity: number
  unit_price: number
  [key: string]: unknown
}

export interface ConsistencySection<T extends ConsistencyItem = ConsistencyItem> {
  title: string
  items: T[]
  [key: string]: unknown
}

export interface ConsistencyOptions {
  /** Resolved by the CALLER (env `ESTIMATE_TOTAL_CEILING_USD`, default 2_000_000) —
   * this module reads no env, mirroring the quality-signal thresholds pattern. */
  totalCeiling: number
}

export type ConsistencyFlag =
  | { kind: 'duplicate_collapsed'; description: string; count: number }
  | { kind: 'qty_zero_with_price'; description: string; unit_price: number }
  | { kind: 'total_over_ceiling'; total: number; ceiling: number }

export interface ConsistencyResult<T extends ConsistencyItem = ConsistencyItem> {
  sections: ConsistencySection<T>[]
  flags: ConsistencyFlag[]
  overCeiling: boolean
}

/** Punctuation can distinguish measurements and scope, so retain it in the key. */
function normalizeDescription(description: unknown): string {
  if (typeof description !== 'string') return ''
  return description
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
}

/** The same label can describe different work or carry different financial terms. */
function dedupeKey(item: ConsistencyItem): string {
  return JSON.stringify([
    normalizeDescription(item.description), item.quantity, item.unit_price,
    normalizeDescription(item.unit), normalizeDescription(item.basis),
    item.taxable ?? true, item.tax_category ?? null, item.discount ?? 0,
    item.cost ?? null, item.markup_pct ?? null, item.optional ?? false,
    item.minimum_price ?? null,
  ])
}

/**
 * checkEstimateConsistency — pure, channel-neutral (ENGINE-01 discipline like
 * vagueness.ts). Collapses exact-duplicate line items, flags qty-0-with-price
 * lines, and evaluates the over-ceiling verdict on the caller-supplied computed
 * total. Never throws — degenerate input (null sections/items, malformed fields)
 * degrades to an empty/no-op result rather than crashing generation.
 */
export function checkEstimateConsistency<T extends ConsistencyItem = ConsistencyItem>(
  sections: ConsistencySection<T>[] | null | undefined,
  computedTotal: number,
  opts: ConsistencyOptions
): ConsistencyResult<T> {
  try {
    const flags: ConsistencyFlag[] = []
    const safeSections = Array.isArray(sections) ? sections : []

    // Scope duplicate detection to one section. Repeated work across rooms can
    // carry identical descriptions, quantities and rates.
    const dedupedSections: ConsistencySection<T>[] = safeSections.map((section) => {
      const seen = new Map<string, { count: number; description: string }>()
      const items = Array.isArray(section?.items) ? section.items : []
      const keptItems: T[] = []
      for (const item of items) {
        if (item == null) {
          keptItems.push(item)
          continue
        }
        const key = dedupeKey(item)
        const existing = seen.get(key)
        if (existing) {
          existing.count += 1
          // dropped — a duplicate of the already-kept first occurrence
        } else {
          seen.set(key, { count: 1, description: item.description })
          keptItems.push(item)
        }
      }
      for (const { count, description } of seen.values()) {
        if (count > 1) flags.push({ kind: 'duplicate_collapsed', description, count })
      }
      return { ...(section ?? {}), items: keptItems } as ConsistencySection<T>
    })

    // qty-0-with-price: FLAG only, never mutate the line. Evaluated on the deduped
    // (surviving) items so a collapsed duplicate is never double-flagged.
    for (const section of dedupedSections) {
      for (const item of section.items) {
        if (item == null) continue
        if (
          item.quantity === 0 &&
          typeof item.unit_price === 'number' &&
          item.unit_price > 0
        ) {
          flags.push({
            kind: 'qty_zero_with_price',
            description: item.description,
            unit_price: item.unit_price,
          })
        }
      }
    }

    const ceiling =
      typeof opts?.totalCeiling === 'number' && Number.isFinite(opts.totalCeiling)
        ? opts.totalCeiling
        : Infinity
    const overCeiling =
      typeof computedTotal === 'number' &&
      Number.isFinite(computedTotal) &&
      computedTotal > ceiling
    if (overCeiling) {
      flags.push({ kind: 'total_over_ceiling', total: computedTotal, ceiling })
    }

    return { sections: dedupedSections, flags, overCeiling }
  } catch {
    // Never-throw discipline (mirrors anchorAndClampSections / researchUnmatchedPrices):
    // a consistency-check failure must never break estimate generation.
    return {
      sections: Array.isArray(sections) ? sections : [],
      flags: [],
      overCeiling: false,
    }
  }
}
