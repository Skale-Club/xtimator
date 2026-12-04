import { stripPublicEstimate, stripPublicItem } from '@/lib/estimate/ai-meta'
import { requireServiceClient } from '@/lib/supabase/service'
import type {
  Estimate,
  EstimateSection,
  EstimateItem,
  EstimateWithSections,
} from '@/lib/queries/estimate'
import { getEstimatePhotos } from '@/lib/queries/estimate-photo'
import { serverStorage } from '@/lib/storage/server'
import { toMinorUnits } from '@/lib/money/currency'
import { isShareLinkExpired } from '@/lib/estimates/share-link'
import { isSupportedLanguage } from '@/lib/i18n/resolve-estimate-language'
import { applySignedSnapshot, applySignedCompanyTerms } from '@/lib/estimate/signed-snapshot'
import { loadLatestSignedSnapshot } from '@/lib/queries/estimate-signature' // local binding for share.ts's own 2 call sites
import { resolveDigitalSignature } from '@/lib/features/company-features'
import { computeContentFingerprint } from '@/lib/estimate/content-fingerprint'
import { buildSigningIdentity, loadSigningPreparedBy, SIGNING_PROJECT_COLUMNS } from '@/lib/estimate/signing-identity'
import type { SnapshotSourceEstimate, SnapshotSourceSection } from '@/lib/estimate/signed-snapshot'
import { loadArchivedEstimatePhotos, loadReviewPhotos, readReviewedPhotos } from '@/lib/estimate/signed-attachments'
import type { SignedEstimateAttachment } from '@/lib/estimate/signed-attachment-types'
import { isOfferExpired } from '@/lib/estimate/offer-expiry'

type PublicCompanyRow = {
  digital_signature_allowed?: boolean | null
  digital_signature_enabled?: boolean | null
} & Record<string, unknown>

/**
 * The anonymous viewer gets only the FINAL yes/no for online signing (platform
 * switch AND tenant switch). `digital_signature_allowed` is stripped: the
 * platform switch is never exposed. Signing fingerprints use document terms
 * and identity, so this feature-switch overlay does not change them.
 */
function toPublicCompany(row: PublicCompanyRow) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { digital_signature_allowed: _allowed, ...rest } = row
  return { ...rest, digital_signature_enabled: resolveDigitalSignature(row).active }
}


// Internal fields never sent to the public browser payload: share_token is a
// bearer credential the viewer already holds. attachedPhotos is also omitted
// here and redeclared below with a signed `url` — the raw Photo rows (with
// storage_path only) never leave the server; anon visitors have no session
// to resolve their own signed URLs with.
export type ShareEstimate = Omit<
  EstimateWithSections,
  'share_token' | 'attachedPhotos'
>

export interface ShareEstimateData {
  estimate: ShareEstimate & {
    project: { name: string; project_type: string | null }
    company: {
      id: string
      name: string
      owner_name: string | null
      phone: string | null
      email: string | null
      website: string | null
      address: string | null
      city: string | null
      state: string | null
      zip: string | null
      logo_url: string | null
      brand_primary_color: string | null
      // notify_on_* flags are internal prefs — intentionally NOT exposed to the
      // public share payload (used only server-side by logEstimateView/respond).
      // stripe_account_id / stripe_connect_status are never exposed publicly:
      // no public component reads them.
      digital_signature_enabled: boolean
      estimate_terms_enabled: boolean
      estimate_terms_text: string | null
      estimate_template_style: string
    }
    /** Phase 70 — Stripe Connect payment state. */
    payment_status: string
    /** Derived from `estimate.total` (dollars) — Math.round(total * 100). */
    total_amount_cents: number
    stripe_checkout_session_id: string | null
    paid_at: string | null
    payment_amount_cents: number | null
    /**
     * Phase 94 — issued invoices for this estimate, exposed to the client so they
     * can pay open invoices from the share link. Only the safe fields are surfaced
     * (no stripe_customer_id / stripe_invoice_id). Filtered to open/paid status.
     */
    invoices: {
      id: string
      kind: 'deposit' | 'balance' | 'full' | 'change_order' | string
      amount_cents: number
      currency_code: string
      status: string
      hosted_invoice_url: string | null
      /** Cumulative refunded amount; 0 when never refunded. */
      refunded_cents?: number
    }[]
    /** Optional per-estimate-version photo attachments, with signed URLs pre-resolved server-side (anon visitors have no session). */
    attachedPhotos: {
      id: string
      storage_path: string
      caption: string | null
      url: string
    }[]
    /** PDFPAR-02 — signature-display data, threaded from loadLatestSignedSnapshot.
     *  All 3 null together = unsigned estimate (no signature block rendered). */
    signerName: string | null
    signedAt: string | null
    signatureImageDataUrl: string | null
    hasSignedSnapshot?: boolean
    signatureAttachmentEvidence?: 'historical_unavailable' | 'unavailable'
    /**
     * Fingerprint of the content a signature would freeze, including party
     * identity, computed from the same rows this page renders. The client
     * sends it back when signing and the sign route refuses on a mismatch, so
     * nobody signs a document that changed after their page loaded. null once
     * a signature exists (nothing left to sign).
     */
    contentFingerprint: string | null
  }
  client: {
    // Phase 162-02 (DOCUX-02) — required by the widened DocumentClient
    // interface so the share renderer can construct a DocumentClient literal
    // without a type error. Not rendered in the share view today, but the
    // shared interface makes it mandatory.
    id: string
    name: string
    email: string | null
    phone: string | null
    address: string | null
    city: string | null
    state: string | null
    zip: string | null
  } | null
  /**
   * "Prepared by" display name for the public document — resolved server-side
   * with the SAME rule as the PDF (lib/pdf/render-estimate-pdf.ts): the
   * creating staff member's company_members.display_name, else the company's
   * owner_name. Only this single display string crosses to the browser.
   */
  preparedBy: string | null
}

async function loadShareEstimatePhotos(
  supabase: ReturnType<typeof requireServiceClient>,
  estimate: Estimate,
  signature: Awaited<ReturnType<typeof loadLatestSignedSnapshot>>,
  approvalEnabled: boolean,
  token: string,
) {
  const storage = serverStorage(supabase)
  const signed = signature?.signed_content
  if (signed?.version === 4) {
    try {
      const photos = await loadArchivedEstimatePhotos(storage, estimate, signed)
      return { photos, manifest: undefined, publicPhotos: photos.map((photo) => ({
        id: photo.id, storage_path: photo.storage_path, caption: photo.caption, url: photo.url,
      })), evidenceIssue: undefined }
    } catch {
      return { photos: [], manifest: undefined, publicPhotos: [], evidenceIssue: 'unavailable' as const }
    }
  }

  const inReview = approvalEnabled && !signature && estimate.is_current !== false && !estimate.client_response &&
    !isOfferExpired(estimate.valid_until, new Date(), estimate.valid_until_time_zone)
  if (inReview) {
    const photos = await loadReviewPhotos(supabase, estimate)
    const reviewed = await readReviewedPhotos(storage, photos)
    return {
      photos,
      manifest: reviewed.map(({ attachment }) => attachment),
      evidenceIssue: undefined,
      publicPhotos: reviewed.map(({ photo, attachment }) => {
        const query = new URLSearchParams({ token, sha256: attachment.sha256 })
        return {
          id: photo.id, storage_path: photo.storage_path, caption: photo.caption,
          url: `/api/estimates/${estimate.id}/attachments/${photo.id}?${query}`,
        }
      }),
    }
  }

  const photos = await getEstimatePhotos(supabase, estimate.id)
  const manifest: SignedEstimateAttachment[] | undefined = signature ? undefined : []
  const publicPhotos = await Promise.all(photos.map(async (photo) => ({
    id: photo.id, storage_path: photo.storage_path, caption: photo.caption,
    url: await storage.getSignedUrl('photos', photo.storage_path, 3600),
  })))
  return { photos, manifest, publicPhotos, evidenceIssue: signature ? 'historical_unavailable' as const : undefined }
}

export async function getEstimateByShareToken(
  token: string
): Promise<ShareEstimateData | null> {
  const supabase = requireServiceClient()

  // Look up estimate by share_token
  const { data: estimateData } = await supabase
    .from('estimates')
    .select('*')
    .eq('share_token', token)
    .single()

  if (!estimateData || estimateData.generation_staged === true) return null

  // Security: expired share links serve NO data (no PII built or returned).
  // The page distinguishes "expired" from "missing" via getShareLinkState().
  const shareExpiresAt =
    (estimateData as { share_expires_at?: string | null }).share_expires_at ?? null
  if (isShareLinkExpired(shareExpiresAt)) {
    return null
  }

  // SEED-057: ai_meta is owner-only; this row is spread into a client component's props.
  const estimate = stripPublicEstimate(estimateData) as Estimate

  // Fetch sections with items (same pattern as fetchEstimateWithSections)
  const { data: sectionsData, error: sectionsError } = await supabase
    .from('estimate_sections')
    .select('*')
    .eq('estimate_id', estimate.id)
    .order('sort_order', { ascending: true })
  if (sectionsError) throw new Error('Could not load the estimate sections', { cause: sectionsError })

  const sections = (sectionsData ?? []) as EstimateSection[]

  const sectionsWithItems = await Promise.all(
    sections.map(async (section) => {
      const { data: itemsData, error: itemsError } = await supabase
        .from('estimate_items')
        .select('*')
        .eq('section_id', section.id)
        .order('sort_order', { ascending: true })
      if (itemsError) throw new Error('Could not load the estimate items', { cause: itemsError })

      return {
        ...section,
        // SEED-057: per-line AI confidence / basis are owner-only.
        items: ((itemsData ?? []) as EstimateItem[]).map(stripPublicItem),
      }
    })
  )

  // TRUST-01: once a signature with a non-null snapshot exists, REPLACE the
  // enumerated rendered-content field set with the frozen snapshot — never
  // merge. Legacy signatures (signed_content IS NULL) fall through
  // unchanged (byte-identical retrocompat). Photo URLs, company branding,
  // and share metadata are NOT part of the overlay set and stay live (see
  // lib/estimate/signed-snapshot.ts's known-limitation doc comment).
  const signedSnapshotRow = await loadLatestSignedSnapshot(supabase, estimate.id)
  const signedContent = signedSnapshotRow?.signed_content ?? null

  // PDFPAR-02 — signature-display data. Both columns are NOT NULL on the
  // estimate_signatures table, so any existing row always has them; only a
  // null row (no signature at all) yields all-null. Deliberately NOT gated
  // on signed_content — that gate is for the TRUST-01 content overlay, a
  // separate concern; a legacy signature (signed_content: null) still has a
  // real signer_name/signature_data and must still show a signature block.
  const signerName = signedSnapshotRow?.signer_name ?? null
  const signedAt = signedSnapshotRow ? signedSnapshotRow.signed_at : null
  const signatureImageDataUrl = signedSnapshotRow?.signature_data ?? null

  // Fetch project + client
  const { data: projectData, error: projectError } = await supabase
    .from('projects')
    .select(SIGNING_PROJECT_COLUMNS)
    .eq('id', estimate.project_id)
    .single()

  if (projectError) throw new Error('Could not load the estimate project', { cause: projectError })
  if (!projectData) return null

  // Fetch only the company fields the public document + pay button render.
  // notify_on_* prefs are deliberately excluded — they're internal and were
  // being serialized to anonymous viewers without ever being displayed.
  const { data: companyData, error: companyError } = await supabase
    .from('companies')
    .select(
      'id, name, owner_name, phone, email, website, address, city, state, zip, logo_url, brand_primary_color, digital_signature_allowed, digital_signature_enabled, estimate_terms_enabled, estimate_terms_text, estimate_template_style'
    )
    .eq('id', estimate.company_id)
    .single()

  if (companyError) throw new Error('Could not load the estimate contractor', { cause: companyError })
  if (!companyData) return null

  const { photos, publicPhotos: attachedPhotos, manifest, evidenceIssue } = await loadShareEstimatePhotos(
    supabase, estimate, signedSnapshotRow, resolveDigitalSignature(companyData).active, token,
  )
  const estimateWithSections: EstimateWithSections = applySignedSnapshot(
    { ...estimate, sections: sectionsWithItems, attachedPhotos: photos }, signedContent,
  )

  const identity = signedContent?.identity ?? buildSigningIdentity(
    companyData,
    projectData,
    await loadSigningPreparedBy(supabase, estimate.company_id, estimate.created_by_user_id, companyData.owner_name ?? null),
    estimate.language,
  )

  // Computed from the LIVE rows (never the signed overlay): it must equal what
  // the sign route rebuilds from the database when the client signs.
  const contentFingerprint = signedSnapshotRow
    ? null
    : computeContentFingerprint(
        estimate as unknown as SnapshotSourceEstimate,
        sectionsWithItems as unknown as SnapshotSourceSection[],
        companyData,
        identity,
        manifest,
      )

  // TRUST-01 v2 (security-hardening S1): a v2 signed snapshot freezes the
  // company Terms & Conditions block too — REPLACE (never merge) enabled +
  // text wholesale, same discipline as applySignedSnapshot above. A v1
  // snapshot or no signature at all is a no-op (renders live terms, today's
  // behavior).
  const companyDataFrozen = applySignedCompanyTerms(
    { ...toPublicCompany(companyData as unknown as PublicCompanyRow), ...identity.company } as ShareEstimateData['estimate']['company'],
    signedContent
  )

  // Phase 94 — issued invoices for this estimate. Expose ONLY the 6 safe fields
  // the client pay-links need; stripe_customer_id / stripe_invoice_id are never
  // sent to the anonymous viewer. Filtered to open/paid (drafts/voids hidden).
  // Defensively coded: degrades to [] if the select chain is unavailable.
  type ShareInvoice = ShareEstimateData['estimate']['invoices'][number]
  let invoices: ShareInvoice[] = []
  try {
    const invoicesQuery = supabase
      .from('invoices')
      .select('id, kind, amount_cents, currency_code, status, hosted_invoice_url, refunded_cents')
    const { data: invoiceRows } = (await invoicesQuery
      ?.eq?.('estimate_id', estimate.id)
      ?.in?.('status', ['open', 'paid'])) ?? { data: null }
    invoices = (invoiceRows ?? []) as ShareInvoice[]
  } catch {
    invoices = []
  }

  // Phase 70 — surface payment fields and derive cents total from `estimate.total`
  // (which is stored in dollars as numeric). Use Math.round to avoid float drift.
  const estimateRaw = estimateData as Record<string, unknown>
  const payment_status =
    typeof estimateRaw.payment_status === 'string'
      ? (estimateRaw.payment_status as string)
      : 'unpaid'
  const stripe_checkout_session_id =
    (estimateRaw.stripe_checkout_session_id as string | null) ?? null
  const paid_at = (estimateRaw.paid_at as string | null) ?? null
  const payment_amount_cents =
    (estimateRaw.payment_amount_cents as number | null) ?? null
  // CRITICAL (TRUST-01): once a snapshot has been applied, the pay amount
  // must key off signed_total — never live estimate.total, which may have
  // drifted since signing. currency_code is read from the (possibly
  // overlaid) estimateWithSections so a signed estimate's pay amount is
  // computed in the currency that was frozen AT SIGNING time.
  const payoutDollars = signedContent
    ? (signedSnapshotRow?.signed_total ?? estimateWithSections.total)
    : estimate.total
  const totalDollars = Number(payoutDollars ?? 0)
  const total_amount_cents = Number.isFinite(totalDollars)
    ? toMinorUnits(totalDollars, estimateWithSections.currency_code)
    : 0

  // Strip internal fields from the estimate before it crosses to the client:
  // share_token (bearer credential), and the raw (no signed-URL) attachedPhotos
  // — replaced below with the signed-URL-resolved version.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { share_token: _shareToken, attachedPhotos: _rawAttachedPhotos, ...safeEstimate } =
    estimateWithSections

  return {
    estimate: {
      ...safeEstimate,
      project: identity.project,
      company: companyDataFrozen,
      payment_status,
      total_amount_cents,
      stripe_checkout_session_id,
      paid_at,
      payment_amount_cents,
      invoices,
      // Override the raw (no-URL) attachedPhotos from safeEstimate with the
      // signed-URL-resolved version built above.
      attachedPhotos,
      signerName,
      signedAt,
      signatureImageDataUrl,
      hasSignedSnapshot: !!signedContent,
      ...(evidenceIssue ? { signatureAttachmentEvidence: evidenceIssue } : {}),
      contentFingerprint,
    },
    client: identity.client ? { ...identity.client, id: identity.client.id ?? '' } : null,
    preparedBy: identity.preparedBy,
  }
}

/**
 * Lightweight, PII-free check of a share link's state — used by the public page
 * to show a friendly "expired" message instead of a generic 404. Selects only
 * non-PII columns.
 */
export type ShareLinkState = 'active' | 'expired' | 'missing'

export async function getShareLinkState(token: string): Promise<ShareLinkState> {
  const supabase = requireServiceClient()
  const { data } = await supabase
    .from('estimates')
    .select('share_expires_at')
    .eq('share_token', token)
    .maybeSingle()

  if (!data) return 'missing'
  const exp = (data as { share_expires_at?: string | null }).share_expires_at ?? null
  if (isShareLinkExpired(exp)) return 'expired'
  return 'active'
}

/**
 * Sibling to getEstimateByShareToken, keyed by the friendly-URL
 * public_slug_token instead of share_token (PUBURL-01/03). Identical
 * service-role + exact-match + expiry-check + PII-stripping discipline --
 * see 20260606000002_drop_estimates_anon_select_policy.sql for the
 * vulnerability class this discipline avoids.
 *
 * CRITICAL (Pitfall 6 / PUBURL-05): exposes the estimate's REAL share_token
 * as `realShareToken` (server-side only) so the friendly route's page.tsx
 * can key logEstimateView/respondToEstimate/expiry checks off the SAME
 * value the canonical estimate page already uses -- never off shortToken.
 */
export interface PublicTokenEstimateData extends ShareEstimateData {
  /** The estimate's real share_token, resolved server-side only for reuse
   *  by logEstimateView/respondToEstimate. NEVER render this into any
   *  client-visible field beyond what EstimateView already does with its
   *  `token` prop today. */
  realShareToken: string
}

export async function getEstimateByPublicToken(
  shortToken: string
): Promise<PublicTokenEstimateData | null> {
  const supabase = requireServiceClient()

  const { data: estimateData } = await supabase
    .from('estimates')
    .select('*')
    .eq('public_slug_token', shortToken)
    .single()

  if (!estimateData || estimateData.generation_staged === true) return null

  const shareExpiresAt =
    (estimateData as { share_expires_at?: string | null }).share_expires_at ?? null
  if (isShareLinkExpired(shareExpiresAt)) {
    return null
  }

  // SEED-057: ai_meta is owner-only; this row is spread into a client component's props.
  const estimate = stripPublicEstimate(estimateData) as Estimate
  const realShareToken = estimate.share_token

  const { data: sectionsData, error: sectionsError } = await supabase
    .from('estimate_sections')
    .select('*')
    .eq('estimate_id', estimate.id)
    .order('sort_order', { ascending: true })
  if (sectionsError) throw new Error('Could not load the estimate sections', { cause: sectionsError })

  const sections = (sectionsData ?? []) as EstimateSection[]

  const sectionsWithItems = await Promise.all(
    sections.map(async (section) => {
      const { data: itemsData, error: itemsError } = await supabase
        .from('estimate_items')
        .select('*')
        .eq('section_id', section.id)
        .order('sort_order', { ascending: true })
      if (itemsError) throw new Error('Could not load the estimate items', { cause: itemsError })

      return {
        ...section,
        // SEED-057: per-line AI confidence / basis are owner-only.
        items: ((itemsData ?? []) as EstimateItem[]).map(stripPublicItem),
      }
    })
  )

  // TRUST-01: same REPLACE-not-merge overlay as getEstimateByShareToken —
  // see that function's comment for the full rationale.
  const signedSnapshotRow = await loadLatestSignedSnapshot(supabase, estimate.id)
  const signedContent = signedSnapshotRow?.signed_content ?? null

  // PDFPAR-02 — same signature-display derivation as getEstimateByShareToken.
  const signerName = signedSnapshotRow?.signer_name ?? null
  const signedAt = signedSnapshotRow ? signedSnapshotRow.signed_at : null
  const signatureImageDataUrl = signedSnapshotRow?.signature_data ?? null

  const { data: projectData, error: projectError } = await supabase
    .from('projects')
    .select(SIGNING_PROJECT_COLUMNS)
    .eq('id', estimate.project_id)
    .single()

  if (projectError) throw new Error('Could not load the estimate project', { cause: projectError })
  if (!projectData) return null

  const { data: companyData, error: companyError } = await supabase
    .from('companies')
    .select(
      'id, name, owner_name, phone, email, website, address, city, state, zip, logo_url, brand_primary_color, digital_signature_allowed, digital_signature_enabled, estimate_terms_enabled, estimate_terms_text, estimate_template_style'
    )
    .eq('id', estimate.company_id)
    .single()

  if (companyError) throw new Error('Could not load the estimate contractor', { cause: companyError })
  if (!companyData) return null

  const { photos, publicPhotos: attachedPhotos, manifest, evidenceIssue } = await loadShareEstimatePhotos(
    supabase, estimate, signedSnapshotRow, resolveDigitalSignature(companyData).active, realShareToken,
  )
  const estimateWithSections: EstimateWithSections = applySignedSnapshot(
    { ...estimate, sections: sectionsWithItems, attachedPhotos: photos }, signedContent,
  )

  const identity = signedContent?.identity ?? buildSigningIdentity(
    companyData,
    projectData,
    await loadSigningPreparedBy(supabase, estimate.company_id, estimate.created_by_user_id, companyData.owner_name ?? null),
    estimate.language,
  )

  // Computed from the LIVE rows (never the signed overlay): it must equal what
  // the sign route rebuilds from the database when the client signs.
  const contentFingerprint = signedSnapshotRow
    ? null
    : computeContentFingerprint(
        estimate as unknown as SnapshotSourceEstimate,
        sectionsWithItems as unknown as SnapshotSourceSection[],
        companyData,
        identity,
        manifest,
      )

  // TRUST-01 v2 (security-hardening S1) — same overlay as
  // getEstimateByShareToken above; see that call site's comment for the
  // full rationale.
  const companyDataFrozen = applySignedCompanyTerms(
    { ...toPublicCompany(companyData as unknown as PublicCompanyRow), ...identity.company } as ShareEstimateData['estimate']['company'],
    signedContent
  )

  type ShareInvoice = ShareEstimateData['estimate']['invoices'][number]
  let invoices: ShareInvoice[] = []
  try {
    const invoicesQuery = supabase
      .from('invoices')
      .select('id, kind, amount_cents, currency_code, status, hosted_invoice_url, refunded_cents')
    const { data: invoiceRows } = (await invoicesQuery
      ?.eq?.('estimate_id', estimate.id)
      ?.in?.('status', ['open', 'paid'])) ?? { data: null }
    invoices = (invoiceRows ?? []) as ShareInvoice[]
  } catch {
    invoices = []
  }

  const estimateRaw = estimateData as Record<string, unknown>
  const payment_status =
    typeof estimateRaw.payment_status === 'string'
      ? (estimateRaw.payment_status as string)
      : 'unpaid'
  const stripe_checkout_session_id =
    (estimateRaw.stripe_checkout_session_id as string | null) ?? null
  const paid_at = (estimateRaw.paid_at as string | null) ?? null
  const payment_amount_cents =
    (estimateRaw.payment_amount_cents as number | null) ?? null
  // CRITICAL (TRUST-01): re-derive from signed_total, never live estimate.total
  // — see getEstimateByShareToken's identical comment for the full rationale.
  const payoutDollars = signedContent
    ? (signedSnapshotRow?.signed_total ?? estimateWithSections.total)
    : estimate.total
  const totalDollars = Number(payoutDollars ?? 0)
  const total_amount_cents = Number.isFinite(totalDollars)
    ? toMinorUnits(totalDollars, estimateWithSections.currency_code)
    : 0

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { share_token: _shareToken, attachedPhotos: _rawAttachedPhotos, ...safeEstimate } =
    estimateWithSections

  return {
    estimate: {
      ...safeEstimate,
      project: identity.project,
      company: companyDataFrozen,
      payment_status,
      total_amount_cents,
      stripe_checkout_session_id,
      paid_at,
      payment_amount_cents,
      invoices,
      attachedPhotos,
      signerName,
      signedAt,
      signatureImageDataUrl,
      hasSignedSnapshot: !!signedContent,
      ...(evidenceIssue ? { signatureAttachmentEvidence: evidenceIssue } : {}),
      contentFingerprint,
    },
    client: identity.client ? { ...identity.client, id: identity.client.id ?? '' } : null,
    preparedBy: identity.preparedBy,
    realShareToken,
  }
}

/**
 * Sibling to getShareLinkState, keyed by public_slug_token instead of
 * share_token (PUBURL-01/05). Same PII-free column selection.
 */
export async function getShareLinkStateByPublicToken(
  shortToken: string
): Promise<ShareLinkState> {
  const supabase = requireServiceClient()
  const { data } = await supabase
    .from('estimates')
    .select('share_expires_at')
    .eq('public_slug_token', shortToken)
    .maybeSingle()

  if (!data) return 'missing'
  const exp = (data as { share_expires_at?: string | null }).share_expires_at ?? null
  if (isShareLinkExpired(exp)) return 'expired'
  return 'active'
}

// ---------------------------------------------------------------------------
// Phase 193-02 — password-lock check, run BEFORE any estimate content is
// fetched.
//
// Deliberately a NEW, additive-only pair of functions rather than a change
// to getEstimateByShareToken/getEstimateByPublicToken's return shape: those
// two are exercised by ~30 existing assertions across
// tests/unit/share-query.test.ts, tests/unit/estimates/public-token.test.ts,
// and tests/unit/storage/anonymous-surface-invariant.test.ts, and changing
// their return type would be a much larger blast radius for zero benefit —
// the goal ("no estimate content/metadata produced before the gate") is
// better served by never CALLING the heavy fetch at all while locked, which
// is exactly what these lightweight lookups make possible.
//
// Each selects ONLY share_password_hash + share_expires_at + language +
// company_id from `estimates` — no sections/items/project/client — and only
// resolves company branding (name/logo/brand color; no PII) when a password
// is actually set. An open (unprotected) link never touches `companies`
// here at all.
// ---------------------------------------------------------------------------

export interface ShareLockBranding {
  companyName: string
  logoUrl: string | null
  brandColor: string | null
}

export type ShareLockCheck =
  | { status: 'missing' }
  | { status: 'expired'; language: 'en' | 'pt' | 'es' }
  | {
      status: 'ok'
      /** The estimate's REAL share_token — the unlock cookie binds to THIS
       *  value even when resolved via the friendly public_slug_token route,
       *  so both public routes share one unlock session per estimate. */
      shareToken: string
      passwordHash: string | null
      branding: ShareLockBranding
      language: 'en' | 'pt' | 'es'
    }

type LockRow = {
  share_token: string
  company_id: string
  share_password_hash: string | null
  share_expires_at: string | null
  language: string | null
}

async function loadShareLockBranding(
  supabase: ReturnType<typeof requireServiceClient>,
  companyId: string
): Promise<ShareLockBranding> {
  const { data } = await supabase
    .from('companies')
    .select('name, logo_url, brand_primary_color')
    .eq('id', companyId)
    .maybeSingle()
  const row = data as { name?: string; logo_url?: string | null; brand_primary_color?: string | null } | null
  return {
    companyName: row?.name ?? '',
    logoUrl: row?.logo_url ?? null,
    brandColor: row?.brand_primary_color ?? null,
  }
}

async function resolveShareLockCheck(row: LockRow | null): Promise<ShareLockCheck> {
  if (!row) return { status: 'missing' }
  const language = isSupportedLanguage(row.language) ? row.language : 'en'
  if (isShareLinkExpired(row.share_expires_at)) return { status: 'expired', language }

  const supabase = requireServiceClient()
  const branding = row.share_password_hash
    ? await loadShareLockBranding(supabase, row.company_id)
    : { companyName: '', logoUrl: null, brandColor: null }

  return {
    status: 'ok',
    shareToken: row.share_token,
    passwordHash: row.share_password_hash,
    branding,
    language,
  }
}

export async function getShareLockCheck(token: string): Promise<ShareLockCheck> {
  const supabase = requireServiceClient()
  const { data } = await supabase
    .from('estimates')
    .select('share_token, company_id, share_password_hash, share_expires_at, language')
    .eq('share_token', token)
    .maybeSingle()

  return resolveShareLockCheck(data as LockRow | null)
}

export async function getShareLockCheckByPublicToken(shortToken: string): Promise<ShareLockCheck> {
  const supabase = requireServiceClient()
  const { data } = await supabase
    .from('estimates')
    .select('share_token, company_id, share_password_hash, share_expires_at, language')
    .eq('public_slug_token', shortToken)
    .maybeSingle()

  return resolveShareLockCheck(data as LockRow | null)
}
