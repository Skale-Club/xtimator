# Estimate creation and pricing correction plan

December 3, 2026 · Proposed · Baseline `dev` at `6b97a697`

## Outcome

A contractor can turn a walkthrough into an editable quote whose quantities, agreed rates, minimum charges and taxes survive generation, refinement, save and delivery. If Xtimator cannot read part of the walkthrough, the contractor can tell what happened and recover it. The product target runs from the start of capture through a confirmed send in under five minutes.

## Evidence from the second review

Examples use synthetic data and zero tax unless stated. Monetary results below came from running the repository's pricing and totals functions in memory.

| Case | Observed at baseline | Acceptance |
|---|---|---|
| Area service at $2/sq ft, $150 minimum, 20 sq ft | The form saves the minimum in `unit_price`. Generation multiplies $150 by 20 and returns $3,000. A legacy row with zero in that field returns $40. | Both representations produce $150. At 75 sq ft charge $150, at 100 charge $200. |
| Fixed service at $300/job, proposed line of 100 sq ft | Default name matching produces $30,000 with catalog provenance. Even with unit checking enabled, an incompatible first row can hide a compatible second row with the same name. | Match the unique compatible entry, independently of row order and of the price-band flag. Otherwise surface the uncertainty. |
| One $150 faucet installation in each of two bathrooms | Removing duplicates across sections drops one installation and the sum falls from $300 to $150. | Preserve both rooms, items and amounts. |
| Refine the summary of an estimate containing an exempt $100 line with a $10 discount | Omitting optional fields resets the discount and taxable flag. A unit-only edit also qualifies as unchanged. The merge can report zero changed lines. | Narrative edits preserve $90 and the exemption. A unit, tax or discount change appears in the preview before application. |
| A source query returns an error and null data | The real recording, photo and catalog readers return empty arrays against a simulated database error. A failure on a later catalog page can look like the end of the book. | Distinguish a successful empty result from an unavailable or incomplete source before issuing a paid generation call. |

Further code inspection found the prompt prints the stored minimum as a unit rate, the manual picker copies that number into a row, and a folder-wide adjustment updates the compatibility price without updating its underlying area rate or minimum. Refine reads the company's current currency while automatic patch persistence takes the base estimate's currency. Standalone capture screens redirect on completion without displaying the skipped-photo count. These findings came from source inspection. No production incidence or live model performance was measured.

## Implementation order

### 1. Establish the pricing contract and regression fixtures

Build the five examples above into the existing pricing, consistency, refine and capture suites. Include a price-book row built through the normal create/update path and a legacy fixture. Add an integration fixture that follows the same line through generation, manual selection, save and read-back. Replace the tests that currently require cross-section deletion and treat a failed photo query as an empty success. Keep within-section duplicate and genuine-empty controls.

Define fixed price per declared unit, area rate with a service minimum, and base plus selected add-ons. Use the document's currency for an existing estimate and company defaults for a new one. Treat a missing unit, conflicting same-name candidates, a size preset without a selected size or an unspecified add-on as unresolved where they would change the price. Capture those cases for owner review. Get product agreement on the scope of a service minimum when one job is split across rooms or visits. Proposed default applies one floor to each explicitly identified service occurrence and preserves an agreed fixed job price.

### 2. Correct catalog interpretation throughout creation and editing

Keep typed pricing fields authoritative for the estimate. Reuse one pure calculation for generation, changed lines in refine, the prompt's description of each price rule and the manual picker. Filter candidates by company, document currency, pricing type and canonical unit before selecting by name. Preserve exact matches and safe aliases such as “sq ft” and “square feet”. Treat sq ft, m² and job as different units. Keep the existing price-book, accepted-history, research and model precedence for valid candidates. Ensure an ambiguous candidate or an unavailable catalog cannot pass as a verified catalog price.

For area pricing, compute the measured charge and then the minimum shortfall in integer minor units. Proposed representation for the existing quantity-times-rate document is a measured line plus a linked minimum adjustment when needed. For 31 sq ft at $2 with a $150 minimum, show $62 plus $88. Preserve a group identifier and a snapshot of the rule when it must be reapplied after a quantity edit. Apply the shortfall once, inherit applicable taxation and define discount order with fixtures. On explicit manual price override, preserve the owner's choice on save and refine. Verify zero and fractional quantities, floor crossings, discounts and tax before committing to the storage change.

Apply the same rules to desktop and mobile editors, new rows, existing rows and Page view. Align folder-wide adjustments with the monetary fields each service actually uses, including selected pricing components where applicable. Save them atomically. Check repeated adjustment, edit-after-adjustment, mixed currencies, fixed zero-price rows and deleted entries. An existing document must reopen with its original saved amounts even after the catalog changes.

Start with `lib/actions/price-book.ts`, `lib/ai/price-anchoring.ts`, `lib/ai/prompt-builder.ts`, `lib/estimate/pricing/resolve-prices.ts`, `lib/estimate/compute-totals.ts` and `components/workspace/estimate/use-estimate-reducer.ts`.

### 3. Preserve scope, overrides and financial changes during refinement

Limit automatic duplicate removal to demonstrably identical work in the same section and scope. Compare relevant unit, quantity, price, basis, taxes, discounts, optional status and cost/markup. Where identical-looking rows may represent separate work, retain them for review. Apply the same rule to the AI-proposed comparison total and to the persisted total.

Distinguish an omitted field from an intentional change when merging existing lines. Preserve the original line ID, manual overrides, exemption, discount and costs during a narrative edit. Use consistent field comparison in the refine price resolver, preview, apply action and automatic patch. Show the old and new financial effects in the review. A change of unit requires a compatible price and a visible diff even if the number is unchanged. Verify repeated section titles and reordered lines. Use the base document's currency throughout refine and exclude other currencies from manual selection.

Run identical fixtures through fresh generation, regeneration, interactive refine preview/apply/discard and the optional automatic patch enabled and disabled. Cover “change summary only”, “change unit only”, explicit removal of a discount, rejected patch and concurrent edits before apply.

Start with `lib/estimate/quality/consistency.ts`, `lib/estimate/refine-merge.ts`, `lib/estimate/graph/nodes/refine.ts`, `lib/estimate/graph/patch-refine.ts` and `lib/services/persist-patched-estimate.ts`.

### 4. Make incomplete input recoverable

Use strict source reads at the generation boundary for recordings, photos and every page of the company's price book. Retain the intended empty-state behavior for display callers. Retry transient source-read failures with the same request identity before invoking the next paid step. Distinguish zero photos, known individual image failures and inability to enumerate photos. Persist known omissions or unknown completeness with the attempt result. Have the shared capture modal, background watcher, dedicated screens and reopened draft surface the same status.

Preserve completed transcripts, image analyses, request IDs and debit keys on retry. If one known photo is unreadable and other usable inputs exist, carry the warning to the owner. If there is no usable source, request another input or allow manual editing. Verify a failed second catalog page, a lost response, a canceled photo, all photos unreadable and recovery after closing the browser. Check the dedicated photo job plus mixed audio/text-and-photo generation, and inspect the WhatsApp adapter separately before claiming channel parity.

Start with `lib/queries/recording.ts`, `lib/queries/photo.ts`, `lib/queries/price-book.ts`, `lib/estimate/photos/analyze-pending-photos.ts`, both photo/generation Inngest workers and `components/projects/dedicated-generation-outcome.ts`.

### 5. Prove the delivered quote and measure the five-minute journey

| Check | Evidence required |
|---|---|
| Pricing and data | Unit tests, real persistence round trip in DEV, unchanged unrelated rows, exact cents on save and reopen, one current version and correct debit count after retries. |
| Document | Compare quantity, unit, rate, adjustment, tax, discount and grand total in Width view, Page view, public link and downloaded PDF. Verify a manual revision and a previously saved document. |
| Real workflow | Follow audio plus photos, text only, photos only and a manual quote. Cover first generation, adding missing details and editing a generated quote. Use controlled recipients and synthetic jobs. Include physical iPhone Safari and Android Chrome for microphone, camera and background recovery. |
| AI quality | Use the existing golden cases and rubric for scope, quantities, units and totals. Add catalog-minimum, repeated-room and incomplete-source jobs. Compare to a human-priced reference and record missing scope, owner corrections and cost per completed quote. Run paid model acceptance only in the approved evaluation environment. |
| Time | Measure capture start, end of recording, first editable draft, final save and confirmed send. Report sample size, device, input duration, median, p95 and fraction under five minutes. Count abandoned, failed and retried attempts separately. The product target includes recording and owner review. |

### 6. Release and historical documents

Ship source recovery independently if ready. Keep financial fixes together until generation, manual editing and refinement pass the same fixtures. If preserving rule snapshots needs a migration, use an additive, backward-readable change and apply it by hand in DEV before release. Rehearse rollback on DEV with both old and new documents. Require normal CI and owner authorization for production, then verify the deployed SHA, Inngest sync and a controlled capture.

Monitor unresolved catalog matches, floors applied, suspected duplicates retained, partial-source warnings and draft-to-send completion. Compare against the pre-release baseline. Stop rollout if document surfaces disagree by a cent, a narrative edit changes money, or a retry creates a duplicate draft or charge. For past documents, a separately authorized read-only inventory can flag *possible* cases. Historical catalog values and rejected AI lines may be unrecoverable. Any correction to a sent or accepted quote belongs in an explicit owner-reviewed revision.

## Baseline verification

On December 3, 97 tests passed across seven targeted files covering anchoring, resolution, consistency, pending photos, patch refine, version persistence and the evaluation harness. The in-memory probes above exercised the actual repository functions with synthetic inputs. This evidence describes the baseline and supplies acceptance fixtures for implementation. Live AI, production data, physical devices, actual delivery and the five-minute target remain separate acceptance work.

## Development implementation

The service minimum is stored on the measured estimate item. The calculation takes the greater of the measured charge and the stored floor before applying line discount and tax. The estimate shows the measured rate, the actual line amount and a minimum-charge note when the floor applies. Editing the quantity recalculates the total from the saved rule. Overriding the price or changing to an incompatible unit removes the saved floor. This representation keeps one editable row and makes the floor readable on a reopened or signed document.

A measured line represents one service occurrence. For a contractor who charges a common minimum across rooms, the measured quantities should be combined on that service line. Add-on configurations stay subject to owner selection. Manual selection of the base service inserts its base rate. The generator flags uncertainty when an add-on configuration cannot be priced from the supplied scope. Historical documents keep their original saved totals.

The two additive migrations were applied and read back in Xtimator's Supabase DEV. For production, apply those migrations before enabling the corresponding application build. Once an estimate with a saved minimum exists, keep floor-aware quote editing in the rollback build so an older editor cannot recompute it as a plain quantity-times-rate line.
