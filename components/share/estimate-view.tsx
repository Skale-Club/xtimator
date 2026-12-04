'use client'


import { LocalizedError } from '@/components/i18n/localized-error'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import dynamic from 'next/dynamic'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { BottomSheetCloseButton, BottomSheetContent } from '@/components/ui/bottom-sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { CheckCircle, XCircle, Loader2, PenLine, Receipt, ExternalLink, Download } from 'lucide-react'
import { respondToEstimate } from '@/app/estimate/[token]/actions'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { ensureReadableOnWhite, readableTextColor } from '@/lib/color/contrast'
import type { ShareEstimateData } from '@/lib/queries/share'
import { useTranslation } from '@/lib/i18n/use-translation'
import { ScopedLanguageProvider } from '@/lib/i18n/language-context'
import { formatMinorUnits, toMinorUnits } from '@/lib/money/currency'
import type { ComponentType } from 'react'
import { FlagUS, FlagBR, FlagES } from '@/components/app-shell/flags'
import { isSupportedLanguage, LANGUAGE_LABELS, type EstimateLanguage } from '@/lib/i18n/resolve-estimate-language'
import { SignaturePad } from '@/components/share/signature-pad'
import { SignatureReceiptNotice } from '@/components/share/signature-receipt-notice'
import { ProposalBar } from '@/components/share/proposal-bar'
import { ContractSection } from '@/components/share/contract-section'
import type { ContractSummary } from '@/lib/change-orders/types'
import { formatDate, formatEstimateNumber } from '@/lib/estimate/document/format'
import type { DocumentSignature } from '@/lib/estimate/document/model'
import type { PublicSignatureReceiptStatus } from '@/lib/estimate/public-signature-receipt'
import { getSigningConsent } from '@/lib/estimate/signing-consent'
import { isOfferExpired, OFFER_EXPIRY_TIME_ZONE } from '@/lib/estimate/offer-expiry'
import { useEstimateTracking } from '@/hooks/use-estimate-tracking'
import type {
  EstimateDocumentData,
  DocumentCompany,
  DocumentClient,
} from '@/components/workspace/estimate/estimate-document'
import {
  type EstimateTemplateId,
  isEstimateTemplateId,
  DEFAULT_ESTIMATE_TEMPLATE_ID,
} from '@/lib/estimate/templates/registry'

const ESTIMATE_RELOAD_NOTICE = {
  updated: { message: 'This estimate was just updated. Review the latest version before signing.', action: 'Load latest version' },
  unavailable: { message: 'This link is no longer available. Please reload the page.', action: 'Load latest version' },
  answered: { message: 'This estimate has already been answered.', action: 'Reload page' },
  locked: { message: 'This estimate is password-protected. Reload the page to unlock it.', action: 'Reload page' },
} as const

// The public recipient page only ever renders ONE template. Statically
// importing both shipped the classic editor (2k LOC + @dnd-kit) AND the modern
// renderer to every visitor. next/dynamic splits each into its own chunk so
// only the selected template's code is fetched. SSR stays enabled (default) so
// the document still renders server-side for the recipient / SEO; dynamic
// nonetheless code-splits the client chunk. A skeleton covers the client
// hydration/lazy-load window.
function DocumentSkeleton() {
  return (
    <div className="space-y-4 rounded-lg border border-border bg-card p-6" aria-busy>
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-4 w-64" />
      <Skeleton className="h-40 w-full" />
    </div>
  )
}

const EstimateDocument = dynamic(
  () =>
    import('@/components/workspace/estimate/estimate-document').then(
      (m) => m.EstimateDocument
    ),
  { loading: () => <DocumentSkeleton /> }
)

const EstimateDocumentModern = dynamic(
  () =>
    import('@/components/share/estimate-document-modern').then(
      (m) => m.EstimateDocumentModern
    ),
  { loading: () => <DocumentSkeleton /> }
)

const FLAG_MAP_LANG: Record<string, ComponentType<{ className?: string }>> = {
  en: FlagUS,
  pt: FlagBR,
  es: FlagES,
}

function LanguageFlagChip({ lang }: { lang: string | null | undefined }) {
  if (!lang) return null
  const F = FLAG_MAP_LANG[lang] ?? FlagUS
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-border/50 bg-muted/30 text-xs text-foreground/80">
      <F className="h-3.5 w-3.5 rounded-[2px]" />
      {LANGUAGE_LABELS[lang as EstimateLanguage] ?? lang.toUpperCase()}
    </span>
  )
}

interface EstimateViewProps {
  estimate: ShareEstimateData['estimate']
  client: ShareEstimateData['client']
  token: string
  alreadyResponded: boolean
  receiptStatus?: PublicSignatureReceiptStatus | null
  appName: string
  whiteLabelMode?: boolean
  /** "Prepared by" name, resolved server-side with the PDF's rule
   *  (company_members.display_name of the creator, else company.owner_name). */
  preparedBy?: string | null
  /** The owner (or a teammate) is previewing their own link: show a banner and
   *  skip engagement tracking so the visit never reaches Insights. */
  ownerPreview?: boolean
  /** Accepted estimates only: the change orders and contract total. */
  contract?: ContractSummary | null
  /** change order id -> public path, resolved server-side (the summary rows carry no token). */
  contractLinks?: Record<string, string>
}

// Pre-launch audit fix: an anonymous client's browser has no prior
// LanguageProvider preference, so without this scoped override every
// t() call below rendered in English regardless of estimate.language —
// the language the contractor actually sent the estimate in. Scoping the
// override HERE (rather than in EstimateViewInner) is required: a
// component can't consume a context provider it renders itself.
export function EstimateView(props: EstimateViewProps) {
  const language = isSupportedLanguage(props.estimate.language) ? props.estimate.language : 'en'
  return (
    <ScopedLanguageProvider language={language} setLanguage={() => {}}>
      <EstimateViewInner {...props} />
    </ScopedLanguageProvider>
  )
}

function EstimateViewInner({
  estimate,
  client,
  token,
  alreadyResponded,
  receiptStatus = null,
  appName,
  whiteLabelMode = false,
  preparedBy = null,
  ownerPreview = false,
  contract = null,
  contractLinks = {},
}: EstimateViewProps) {
  const { t } = useTranslation()
  const [responding, setResponding] = useState(false)
  const [responded, setResponded] = useState(alreadyResponded)
  const [responseValue, setResponseValue] = useState<string | null>(estimate.client_response)
  const [error, setError] = useState<string | null>(null)
  const [showSignaturePad, setShowSignaturePad] = useState(false)
  const [confirmingDecline, setConfirmingDecline] = useState(false)
  const [signerName, setSignerName] = useState('')
  const [signerEmail, setSignerEmail] = useState('')
  const [signatureData, setSignatureData] = useState<string | null>(null)
  const [committedSignature, setCommittedSignature] = useState<DocumentSignature | null>(null)
  const [committedReceiptStatus, setCommittedReceiptStatus] = useState<PublicSignatureReceiptStatus | null>(null)
  const [isSubmittingSignature, setIsSubmittingSignature] = useState(false)
  const [signNotice, setSignNotice] = useState<
    'updated' | 'superseded' | 'unavailable' | 'refreshing' | 'expired' | 'answered' | 'link-expired' | 'locked' | null
  >(null)
  const noticeRef = useRef<HTMLDivElement | null>(null)
  const responseRef = useRef<HTMLDivElement | null>(null)
  const signatureOpenerRef = useRef<HTMLButtonElement | null>(null)
  const desktopAcceptRef = useRef<HTMLButtonElement | null>(null)
  const mobileAcceptRef = useRef<HTMLButtonElement | null>(null)
  const validUntil = estimate.valid_until ?? null
  const expiryTimeZone = estimate.valid_until_time_zone ?? OFFER_EXPIRY_TIME_ZONE
  const [offerExpired, setOfferExpired] = useState(() => isOfferExpired(validUntil, new Date(), expiryTimeZone))

  useEffect(() => {
    if (!validUntil || responded) return
    function checkOfferExpiry() {
      setOfferExpired(isOfferExpired(validUntil, new Date(), expiryTimeZone))
    }
    checkOfferExpiry()
    const timer = window.setInterval(checkOfferExpiry, 30_000)
    document.addEventListener('visibilitychange', checkOfferExpiry)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', checkOfferExpiry)
    }
  }, [validUntil, expiryTimeZone, responded])

  useEffect(() => {
    if (signNotice) noticeRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
  }, [signNotice])

  // Phase 193-01 — scoped to the rendered document surface only (not the
  // whole page: the proposal bar, invoice cards, etc. live outside it), so
  // click coordinates and doc_h stay meaningful for a future heatmap overlay.
  const documentContainerRef = useRef<HTMLDivElement | null>(null)
  const { trackAction } = useEstimateTracking({
    token,
    containerRef: documentContainerRef,
    enabled: !ownerPreview,
    companyWebsite: estimate.company.website ?? null,
  })

  const { company, project } = estimate
  // Online approval exists ONLY when the company requires a digital signature.
  // When off, the contractor records the response inside the app and this page
  // renders no accept/decline UI at all. When on, Accept means sign.
  const approvalEnabled = company.digital_signature_enabled === true
  // A superseded version (the business issued a newer one) can no longer be
  // answered through its old link; an answered one keeps rendering as before.
  const isSuperseded = estimate.is_current === false
  // The server still handles submissions from an open sheet after the deadline.
  // A prior attempt may have committed just before midnight and lost its reply.
  const canRespond = approvalEnabled && !responded && !isSuperseded && signNotice === null
  const showAccept = canRespond && !offerExpired
  const showSupersededNotice = isSuperseded && !responded
  const brandColor = company.brand_primary_color ?? SYSTEM_COLORS.primary
  // Render-time WCAG adaptation (stored brand color never mutated):
  const brandText = ensureReadableOnWhite(brandColor) // brand color as text on white
  const brandOnFill = readableTextColor(brandColor) // fixed foreground over a brand fill

  // ---------------------------------------------------------------------------
  // Convert to EstimateDocument types
  // ---------------------------------------------------------------------------

  const documentCompany: DocumentCompany = {
    name: company.name,
    owner_name: company.owner_name,
    phone: company.phone,
    email: company.email,
    website: company.website,
    address: company.address,
    city: company.city,
    state: company.state,
    zip: company.zip,
    logo_url: company.logo_url,
    brand_primary_color: company.brand_primary_color,
  }

  const documentClient: DocumentClient | null = client
    ? {
        id: client.id,
        name: client.name,
        email: client.email,
        phone: client.phone,
        address: client.address,
        city: client.city,
        state: client.state,
        zip: client.zip,
      }
    : null

  const documentData: EstimateDocumentData = {
    summary: estimate.summary,
    notes: estimate.notes,
    timeline: estimate.timeline,
    payment_terms: estimate.payment_terms,
    warranty_terms: estimate.warranty_terms,
    discount_type: estimate.discount_type,
    discount_value: estimate.discount_value,
    discount_amount: estimate.discount_amount,
    tax_rate: estimate.tax_rate,
    tax_amount: estimate.tax_amount,
    subtotal: estimate.subtotal,
    total: estimate.total,
    // v4.11 deposit — read the server row with retrocompat no-op defaults. The
    // full share-doc deposit rendering is Phase 134; here we just feed the type
    // so the document surface doesn't crash. balance_due defaults to total so
    // the view-mode Balance Due line stays hidden (byte-identical) until set.
    deposit_type: (estimate as { deposit_type?: string }).deposit_type ?? 'none',
    deposit_value: (estimate as { deposit_value?: number | null }).deposit_value ?? null,
    deposit: (estimate as { deposit?: number | null }).deposit ?? 0,
    balance_due: (estimate as { balance_due?: number | null }).balance_due ?? estimate.total,
    currency_code: estimate.currency_code ?? 'USD',
    estimate_date: (estimate as { estimate_date?: string | null }).estimate_date ?? null,
    valid_until: validUntil,
    estimate_number: (estimate as { estimate_number?: string | null }).estimate_number ?? null,
    // Phase 162-04 (DOCUX-01) — thread persisted overrides to the classic
    // share renderer so hidden sections stay hidden. Phase 163 will wire the
    // same into the send-hub PDF/plain-text renderers; here we just feed
    // EstimateDocument so its resolver call gates section visibility. NULL
    // preserves today's byte-identical behavior (all sections visible).
    presentation_settings:
      (estimate as { presentation_settings?: unknown }).presentation_settings as
        | import('@/lib/estimate/presentation-settings').PresentationSettings
        | null
        | undefined ?? null,
    signature: committedSignature ?? (
      estimate.signerName && estimate.signedAt && estimate.signatureImageDataUrl
        ? {
            signerName: estimate.signerName,
            signedAt: estimate.signedAt,
            signatureDataUrl: estimate.signatureImageDataUrl,
          }
        : null
    ),
    // Signed URLs are already resolved server-side in lib/queries/share.ts
    // (getEstimateByShareToken) — anon visitors have no session to call
    // getSignedUrl with, so no client-side resolution happens here.
    attachedPhotos:
      (
        estimate as unknown as {
          attachedPhotos?: {
            id: string
            storage_path: string
            caption: string | null
            url: string
          }[]
        }
      ).attachedPhotos ?? [],
    sections: estimate.sections.map((s) => ({
      id: s.id,
      title: s.title,
      subtotal: s.subtotal,
      items: s.items.map((i) => ({
        id: i.id,
        description: i.description,
        quantity: i.quantity,
        unit: i.unit,
        unit_price: i.unit_price,
        minimum_price: i.minimum_price,
        total: i.total,
        price_source: i.price_source,
      })),
    })),
  }

  // Registry-resolved templateId — guarded via isEstimateTemplateId, never a raw
  // string comparison. Legacy/unrecognized values fall back to the default (classic).
  const templateId: EstimateTemplateId = isEstimateTemplateId(
    estimate.company.estimate_template_style
  )
    ? estimate.company.estimate_template_style
    : DEFAULT_ESTIMATE_TEMPLATE_ID

  // Only invoices this view can actually ACT on: a paid one (confirmation) or
  // an open one carrying its hosted link. Deriving the list before the card
  // decides to render is what keeps an "Invoices" heading from appearing over
  // empty space (an open invoice whose hosted_invoice_url has not landed yet
  // used to produce exactly that). Actionable rows sort first.
  const renderableInvoices = estimate.invoices
    .filter((inv) => inv.status === 'paid' || (inv.status === 'open' && !!inv.hosted_invoice_url))
    .slice()
    .sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1))

  // Amount still uninvoiced (e.g. the deposit was paid but the balance invoice
  // has not been issued yet). Without this line the customer sees "Paid:
  // deposit — $X" and no statement of what remains.
  // Sum EVERY active invoice, not just the renderable ones: an issued invoice
  // whose hosted link has not landed yet is still money already invoiced, and
  // counting only the rendered rows would overstate what remains.
  const invoicedCents = estimate.invoices
    .filter((inv) => inv.status !== 'void' && inv.status !== 'uncollectible')
    .reduce((sum, inv) => sum + (inv.amount_cents ?? 0), 0)
  // With a contract (accepted estimate + approved change orders) the amount
  // still to invoice is measured against the whole contract, so a change order
  // invoice never makes the estimate look over-invoiced.
  const billableCents = contract ? toMinorUnits(contract.contractTotal, estimate.currency_code ?? 'USD') : (estimate.total_amount_cents ?? 0)
  const uninvoicedCents = Math.max(0, billableCents - invoicedCents)

  // Company "Estimate Terms" now render INSIDE the document (first terms card),
  // exactly as in the PDF/preview, so the public page and the PDF carry the
  // same content. Passed identically to both templates.
  const companyTerms = {
    enabled: company.estimate_terms_enabled ?? false,
    text: company.estimate_terms_text ?? null,
  }

  const consent = getSigningConsent('estimate', estimate.language)
  const lang = consent.locale
  const total = formatMinorUnits(estimate.total_amount_cents ?? 0, estimate.currency_code ?? 'USD')
  // Same values/formatting the document header shows.
  const estimateNumber = formatEstimateNumber({
    estimate_number: documentData.estimate_number ?? null,
    estimate_seq: estimate.estimate_seq,
  })
  const estimateDate = formatDate(documentData.estimate_date ?? estimate.created_at, lang)
  const respondedAt = committedSignature?.signedAt ?? estimate.responded_at
  const respondedOn = respondedAt ? formatDate(respondedAt, lang) : null

  function openSignature(event: MouseEvent<HTMLButtonElement>) {
    if (!showAccept) return
    if (isOfferExpired(validUntil, new Date(), expiryTimeZone)) {
      setSignNotice('expired')
      return
    }
    signatureOpenerRef.current = event.currentTarget
    trackAction('sign_start')
    setSignatureData(null)
    setError(null)
    setConfirmingDecline(false)
    setShowSignaturePad(true)
  }

  function resetSignatureSheet() {
    setShowSignaturePad(false)
    setSignatureData(null)
    setSignerName('')
    setSignerEmail('')
    setConfirmingDecline(false)
    setError(null)
  }

  function closeSignature() {
    if (isSubmittingSignature || responding) return
    resetSignatureSheet()
  }

  // ---------------------------------------------------------------------------
  // Respond handlers
  // ---------------------------------------------------------------------------

  // Decline is the only response that goes through respondToEstimate; acceptance
  // always goes through the sign route (handleSignAndAccept).
  async function handleDecline() {
    if (!canRespond || responding || isSubmittingSignature) return
    setResponding(true)
    setError(null)
    try {
      const result = await respondToEstimate(token, 'declined')
      if (result.success) {
        setResponded(true)
        setResponseValue('declined')
        resetSignatureSheet()
      } else if (result.error === 'This estimate has already been responded to') {
        setSignNotice('answered')
        resetSignatureSheet()
      } else if (result.error === 'A newer version of this estimate exists') {
        setSignNotice('superseded')
        resetSignatureSheet()
      } else if (result.error === 'This estimate link has expired') {
        setSignNotice('link-expired')
        resetSignatureSheet()
      } else if (result.error === 'Please unlock this estimate to continue') {
        setSignNotice('locked')
        resetSignatureSheet()
      } else {
        setError(result.error ?? 'Something went wrong. Please try again.')
      }
    } catch {
      setError('Something went wrong. Please try again.')
    } finally {
      setResponding(false)
    }
  }

  async function handleSignAndAccept() {
    if (!canRespond || isSubmittingSignature || responding) return
    if (!signerName.trim()) { setError('Please enter your full name.'); return }
    if (!signatureData) { setError('Please add your signature.'); return }
    setIsSubmittingSignature(true)
    setError(null)
    try {
      const res = await fetch(`/api/estimates/${estimate.id}/sign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          signerName: signerName.trim(),
          signerEmail: signerEmail.trim() || undefined,
          signatureData,
          contentVersion: estimate.updated_at,
          contentFingerprint: estimate.contentFingerprint,
        }),
      })
      const body: {
        error?: string
        alreadySigned?: boolean
        signature?: DocumentSignature
        receiptStatus?: PublicSignatureReceiptStatus
      } | null = await res.json().catch(() => null)
      if (!res.ok) {
        const code = body?.error
        if (code === 'offer_expired') {
          setSignNotice('expired')
        } else if (code === 'link_expired') {
          setSignNotice('link-expired')
        } else if (code === 'link_locked') {
          setSignNotice('locked')
        } else if (res.status === 409) {
          setSignNotice(code === 'estimate_superseded'
            ? 'superseded'
            : code === 'estimate_already_responded' || code === 'Estimate already responded to'
              ? 'answered'
              : 'updated')
        } else if (res.status === 404 || res.status === 410 || res.status === 403) {
          setSignNotice('unavailable')
        } else {
          setError(res.status === 429
            ? 'Too many attempts. Please wait before trying again.'
            : code === 'Invalid signer email'
              ? 'Please enter a valid email address'
              : code === 'estimate_attachments_unavailable'
                ? 'The estimate photos are temporarily unavailable. Please try again.'
                : 'Something went wrong. Please try again.')
          return
        }
        resetSignatureSheet()
        return
      }

      resetSignatureSheet()
      const signature = body?.signature
      // A retry can come from a stale tab. Load the actual signed document.
      if (body?.alreadySigned || !signature?.signerName || !signature.signedAt || !signature.signatureDataUrl) {
        setSignNotice('refreshing')
        window.location.reload()
        return
      }
      setCommittedSignature(signature)
      setCommittedReceiptStatus(body?.receiptStatus ?? null)
      setResponded(true)
      setResponseValue('accepted')
    } catch {
      setError('Something went wrong. Please try again.')
    } finally {
      setIsSubmittingSignature(false)
    }
  }

  const showMobileAcceptBar = showAccept && !showSignaturePad
  const isAccepted = responseValue === 'accepted'
  const reloadableNotice = signNotice === 'updated' || signNotice === 'unavailable' || signNotice === 'answered' || signNotice === 'locked'
    ? ESTIMATE_RELOAD_NOTICE[signNotice]
    : null
  const showExpiredNotice = !responded && !isSuperseded &&
    (signNotice === 'expired' || (signNotice === null && offerExpired))
  const offerDeadlineText = validUntil && t('This offer is valid through {date} ({timeZone}).')
    .replace('{date}', formatDate(validUntil, lang))
    .replace('{timeZone}', expiryTimeZone)
  const contactHref = company.email ? `mailto:${company.email}` : company.phone ? `tel:${company.phone}` : null
  const attachmentEvidence = estimate.signatureAttachmentEvidence
  const showSignedPdf = responded && isAccepted && documentData.signature &&
    (committedSignature || estimate.hasSignedSnapshot) && attachmentEvidence !== 'unavailable'

  return (
    <div
      lang={lang}
      aria-busy={signNotice === 'refreshing' || undefined}
      className={
        // Keep the last content clear of the fixed mobile bar (+ iOS home indicator).
        showMobileAcceptBar
          ? 'pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:pb-0'
          : undefined
      }
    >
      {ownerPreview && (
        // Flat band glued to the top of the proposal bar, same width and bleed
        // as the bar (no rounded corners, no floating gap above it).
        <div className="-mx-4 border-b border-border bg-muted px-4 py-2 text-center text-xs text-muted-foreground sm:mx-0">
          {t("You're viewing your own estimate. This visit isn't counted in Insights.")}
        </div>
      )}
      <ProposalBar
        companyName={company.name}
        logoUrl={company.logo_url}
        phone={company.phone}
        email={company.email}
        estimateNumber={estimateNumber}
        estimateDate={estimateDate}
        total={total}
        brandText={brandText}
        showAccept={showAccept}
        onAccept={openSignature}
        acceptRef={desktopAcceptRef}
        trailing={
          estimate.language && estimate.language !== 'en' ? (
            <span className="hidden sm:block">
              <LanguageFlagChip lang={estimate.language} />
            </span>
          ) : null
        }
      />

      <div className="space-y-4 pt-4">
        {reloadableNotice && !responded && (
          <div
            ref={noticeRef}
            role="alert"
            tabIndex={-1}
            data-testid={`estimate-${signNotice}-notice`}
            className="mx-auto flex max-w-4xl flex-col items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-center text-sm text-amber-900 sm:flex-row sm:justify-between sm:text-left"
          >
            <p>{t(reloadableNotice.message)}</p>
            <Button size="sm" onClick={() => window.location.reload()}>
              {t(reloadableNotice.action)}
            </Button>
          </div>
        )}
        {(showSupersededNotice || (signNotice === 'superseded' && !responded)) && (
          <div
            ref={noticeRef}
            role="alert"
            tabIndex={-1}
            data-testid="estimate-superseded-notice"
            className="mx-auto max-w-4xl rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-center text-sm text-amber-900"
          >
            {t('A newer version of this estimate exists. Ask {company} for the latest link.').replace(
              '{company}',
              company.name
            )}
          </div>
        )}
        {(showExpiredNotice || signNotice === 'link-expired') && (
          <div
            ref={noticeRef}
            role="alert"
            tabIndex={-1}
            data-testid={signNotice === 'link-expired' ? 'estimate-link-expired-notice' : 'estimate-offer-expired-notice'}
            className="mx-auto flex max-w-4xl flex-col items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-center text-sm text-amber-900 sm:flex-row sm:justify-between sm:text-left"
          >
            <p>{t(signNotice === 'link-expired'
              ? 'This estimate link has expired. Contact {company} for a new link.'
              : 'This offer has expired. Contact {company} for a revised estimate.').replace('{company}', company.name)}</p>
            {contactHref && (
              <Button asChild variant="outline" size="sm">
                <a href={contactHref}>{t('Contact')}</a>
              </Button>
            )}
          </div>
        )}
        {showAccept && offerDeadlineText && (
          <p className="px-4 text-center text-sm text-muted-foreground">{offerDeadlineText}</p>
        )}

        {/* Document body — registry-resolved templateId selects Classic vs Modern.
            Wrapped in a ref'd div (not the outer page) so use-estimate-tracking's
            click/section/heatmap coordinates are measured against the rendered
            document surface only. The soft shadow lifts the white paper off the
            grey stage. */}
        <div
          ref={documentContainerRef}
          className="rounded-lg shadow-[0_1px_3px_rgba(15,23,42,0.10),0_10px_30px_-10px_rgba(15,23,42,0.25)]"
        >
          {templateId === 'modern' ? (
            <EstimateDocumentModern
              data={documentData}
              company={documentCompany}
              client={documentClient}
              projectName={project.name}
              projectType={project.project_type}
              language={lang}
              estimateVersion={estimate.version}
              estimateSeq={estimate.estimate_seq}
              estimateCreatedAt={estimate.created_at}
              preparedBy={preparedBy}
              companyTerms={companyTerms}
            />
          ) : (
            <EstimateDocument
              mode="view"
              data={documentData}
              company={documentCompany}
              client={documentClient}
              projectName={project.name}
              projectType={project.project_type}
              language={lang}
              estimateVersion={estimate.version}
              estimateSeq={estimate.estimate_seq}
              estimateCreatedAt={estimate.created_at}
              preparedBy={preparedBy}
              companyTerms={companyTerms}
            />
          )}
        </div>

        {/* Change orders + contract total: only ever passed for an accepted estimate. */}
        {contract && contract.changeOrders.length > 0 && (
          <ContractSection contract={contract} links={contractLinks} />
        )}

        {/* Response status. Online approval ON: compact confirmation. OFF: only a
            small neutral line when the contractor already recorded a response
            inside the app. Never a card with buttons. */}
        {responded && (
          <div
            ref={responseRef}
            role="status"
            tabIndex={-1}
            data-testid="response-status"
            className={
              approvalEnabled
                ? 'flex items-center justify-center gap-2 rounded-lg border border-border bg-white px-4 py-3 text-sm'
                : 'text-center text-sm text-white/75'
            }
          >
            {approvalEnabled &&
              (isAccepted ? (
                <CheckCircle className="h-5 w-5 shrink-0 text-green-600" />
              ) : (
                <XCircle className="h-5 w-5 shrink-0 text-red-500" />
              ))}
            <span className={approvalEnabled ? 'font-medium' : undefined}>
              {approvalEnabled
                ? isAccepted
                  ? t('Estimate Accepted')
                  : t('Estimate Declined')
                : isAccepted
                  ? t('Accepted on')
                  : t('Declined on')}
              {!approvalEnabled && respondedOn ? ` ${respondedOn}` : ''}
            </span>
            {approvalEnabled && respondedOn && (
              <span className="text-muted-foreground">· {respondedOn}</span>
            )}
          </div>
        )}

        {responded && isAccepted && attachmentEvidence === 'historical_unavailable' && (
          <p role="status" className="text-center text-sm text-muted-foreground">
            {t('Historical photo evidence is unavailable for this signed estimate.')}
          </p>
        )}
        {responded && isAccepted && attachmentEvidence === 'unavailable' && (
          <div role="alert" className="space-y-2 text-center text-sm text-muted-foreground">
            <p>{t('The signed copy is temporarily unavailable. Reload the page or contact {company}.').replace('{company}', company.name)}</p>
            <Button size="sm" variant="outline" onClick={() => window.location.reload()}>{t('Reload page')}</Button>
            {contactHref && (
              <Button asChild size="sm" variant="link">
                <a href={contactHref}>{t('Contact')}</a>
              </Button>
            )}
          </div>
        )}
        {showSignedPdf && (
          <div className="flex flex-col items-center gap-2 text-center">
            <Button asChild variant="outline">
              <a href={`/api/estimates/${estimate.id}/pdf?token=${encodeURIComponent(token)}`}>
                <Download className="h-4 w-4" aria-hidden />
                {t('Download PDF')}
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">
              {t('Save a copy for your records. If this link expires, contact {company} for a copy.').replace('{company}', company.name)}
            </p>
          </div>
        )}
        {responded && isAccepted && documentData.signature && (
          <SignatureReceiptNotice status={receiptStatus ?? committedReceiptStatus} className="text-center text-sm text-muted-foreground" />
        )}

        {/* Phase 94 — issued-invoice pay links. Open invoices get a "Pay" button to
            the Stripe-hosted invoice page; paid invoices show a muted confirmation. */}
        {renderableInvoices.length > 0 && (
          <Card variant="glass">
            <CardContent className="p-6 sm:p-8 space-y-4">
              <div className="flex items-center gap-2">
                <Receipt className="h-5 w-5" style={{ color: brandText }} />
                <h3 className="text-base font-semibold">{t('Invoices')}</h3>
              </div>
              <div className="space-y-3">
                {renderableInvoices.map((inv) => {
                  const amount = formatMinorUnits(inv.amount_cents, inv.currency_code)
                  const kindLabel =
                    inv.kind === 'deposit'
                      ? t('deposit')
                      : inv.kind === 'balance'
                        ? t('balance')
                        : inv.kind === 'change_order'
                          ? t('Change order')
                          : t('invoice')

                  if (inv.status === 'paid') {
                    return (
                      <div
                        key={inv.id}
                        className="flex items-center gap-2 text-sm text-muted-foreground"
                      >
                        <CheckCircle className="h-4 w-4 text-green-500" />
                        <span>
                          {t('Paid')}: {kindLabel} — {amount}
                        </span>
                        {(inv.refunded_cents ?? 0) > 0 && (
                          <span data-testid="invoice-refund-label" className="font-medium text-amber-600 dark:text-amber-400">
                            {(inv.refunded_cents ?? 0) >= inv.amount_cents
                              ? t('Refunded')
                              : `${t('Partly refunded')}: ${formatMinorUnits(inv.refunded_cents ?? 0, inv.currency_code)}`}
                          </span>
                        )}
                      </div>
                    )
                  }

                  if (inv.status === 'open' && inv.hosted_invoice_url) {
                    return (
                      <Button
                        key={inv.id}
                        asChild
                        size="lg"
                        className="w-full sm:w-auto"
                        style={{ backgroundColor: brandColor, color: brandOnFill }}
                      >
                        <a href={inv.hosted_invoice_url} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="mr-2 h-4 w-4" />
                          {t('Pay')} {kindLabel} — {amount}
                        </a>
                      </Button>
                    )
                  }

                  return null
                })}

                {uninvoicedCents > 0 && (
                  <p className="text-sm text-muted-foreground">
                    {t('Remaining, not yet invoiced')}:{' '}
                    {formatMinorUnits(uninvoicedCents, estimate.currency_code ?? 'USD')}
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Footer */}
        {!whiteLabelMode && (
          <div className="pb-2 text-center text-xs text-white/55">
            <p>
              {t('Generated by')} <span className="font-medium">{appName}</span>
            </p>
          </div>
        )}
      </div>

      {/* Signature step — overlay panel opened by Accept. Accept means sign. */}
      {approvalEnabled && (
        <Dialog open={showSignaturePad && canRespond} onOpenChange={(open) => !open && closeSignature()}>
          {/* The dialog portals to <body>, outside the forced-light share layout, so it
              re-declares the light scope (otherwise it turns dark for dark-mode
              visitors around a white signature canvas). Tighter padding/gaps on
              phones keep the footer actions closer to the fold. */}
          <BottomSheetContent
            data-theme="light"
            lang={lang === 'pt' ? 'pt-BR' : lang}
            desktopClassName="sm:max-w-xl"
            className="text-foreground"
            // Focus the dialog itself, not the name field: auto-focusing the field
            // raises the phone keyboard over the signature box the moment the
            // client taps Accept. They tap the field when they are ready to type.
            onOpenAutoFocus={(e) => {
              e.preventDefault()
              ;(e.currentTarget as HTMLElement | null)?.focus()
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const candidates = [
                responseRef.current, noticeRef.current, signatureOpenerRef.current,
                mobileAcceptRef.current, desktopAcceptRef.current,
              ]
              for (const candidate of candidates) {
                if (!candidate?.isConnected) continue
                candidate.focus()
                if (document.activeElement === candidate) break
              }
            }}
          >
            <DialogHeader
              data-sheet-drag=""
              className="flex shrink-0 flex-row items-center justify-between gap-3 pb-2 pl-5 pr-3 pt-1 text-left touch-none sm:pl-6 sm:pr-4 sm:pt-5"
            >
              <DialogTitle className="flex items-center gap-2 text-base">
                <PenLine className="h-5 w-5" style={{ color: brandText }} />
                {t('Sign to accept this estimate')}
              </DialogTitle>
              <BottomSheetCloseButton label={t('Close')} disabled={isSubmittingSignature || responding} />
              <DialogDescription className="sr-only">
                {consent.statement}
              </DialogDescription>
            </DialogHeader>
            <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 pb-5 pt-1 sm:gap-4 sm:px-6 sm:pb-6">
            <SignaturePad
              signerName={signerName}
              onSignerNameChange={setSignerName}
              signerEmail={signerEmail}
              onSignerEmailChange={setSignerEmail}
              onSignatureChange={setSignatureData}
              brandColor={brandColor}
            />
            {error && <p role="alert" className="text-sm text-red-600"><LocalizedError message={error} /></p>}
            {offerDeadlineText && <p className="text-xs text-muted-foreground">{offerDeadlineText}</p>}
            <p className="text-xs text-muted-foreground">
              {consent.statement}
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button
                size="lg"
                className="bg-green-700 text-white hover:bg-green-800"
                onClick={handleSignAndAccept}
                disabled={isSubmittingSignature || responding || !signerName.trim() || !signatureData}
              >
                {isSubmittingSignature ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle className="mr-2 h-4 w-4" />
                )}
                {t('Sign & Accept Estimate')}
              </Button>
              <Button
                size="lg"
                variant="outline"
                onClick={closeSignature}
                disabled={isSubmittingSignature || responding}
              >
                {t('Cancel')}
              </Button>
            </div>

            {/* Discreet decline — asks for confirmation before anything is sent. */}
            <div className="border-t border-border pt-1 text-center">
              {confirmingDecline ? (
                <div className="space-y-2" data-testid="decline-confirm">
                  <p className="text-sm font-medium">{t('Decline this estimate?')}</p>
                  <div className="flex justify-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-red-300 text-red-600 hover:bg-red-50"
                      onClick={handleDecline}
                      disabled={responding}
                    >
                      {responding && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      {t('Yes, decline')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmingDecline(false)}
                      disabled={responding}
                    >
                      {t('Keep reviewing')}
                    </Button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="py-2.5 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  onClick={() => setConfirmingDecline(true)}
                  disabled={isSubmittingSignature}
                >
                  {t('Decline estimate')}
                </button>
              )}
            </div>
            </div>
          </BottomSheetContent>
        </Dialog>
      )}

      {/* Mobile-only sticky Accept bar (bottom is thumb-reachable). Opens the
          signature panel; hidden while it is open. */}
      {showMobileAcceptBar && (
        <div
          data-testid="mobile-accept-bar"
          data-hide-on-keyboard
          className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-3 border-t border-border bg-background/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur sm:hidden"
        >
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t('Total')}</p>
            <p
              className="truncate text-lg font-semibold leading-tight tabular-nums"
              style={{ color: brandText }}
            >
              {total}
            </p>
          </div>
          <Button
            ref={mobileAcceptRef}
            size="lg"
            className="shrink-0 whitespace-nowrap bg-green-700 text-white hover:bg-green-800"
            onClick={openSignature}
          >
            <CheckCircle className="mr-2 h-4 w-4" />
            {t('Accept Estimate')}
          </Button>
        </div>
      )}
    </div>
  )
}
