import type { CSSProperties } from 'react'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { getShareLinkStateByPublicToken } from '@/lib/queries/share'
import { parsePublicSlugParam } from '@/lib/estimate/public-url'
import { logEstimateView } from '@/app/estimate/[token]/actions'
import { loadPublicContract } from '@/app/estimate/[token]/contract-links'
import { EstimateView } from '@/components/share/estimate-view'
import { isOwnerVisit } from '@/lib/estimates/owner-visit'
import { ExpiredLinkNotice } from '@/components/share/expired-link-notice'
import { EstimateUnlockForm } from '@/components/share/estimate-unlock-form'
import { getBranding } from '@/lib/platform-config'
import { hexToHslTriplet } from '@/lib/color'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { hasPublicEstimateAccess, loadFriendlyEstimate, loadFriendlyEstimateLock, publicEstimateMetadata } from '../public-data'
import { createTranslator } from '@/lib/i18n/translator'
import { readPublicSignatureReceiptStatus } from '@/lib/estimate/public-signature-receipt'

interface FriendlySharePageProps {
  // The first URL segment carries the COMPANY SLUG, but the param key is
  // `token` — Next.js requires every dynamic segment at the same path
  // position to share one name, and the legacy share route owns
  // `app/estimate/[token]`. Two sibling names ([token] vs [companySlug])
  // pass `next build` but crash the router on EVERY runtime request
  // ("You cannot use different slug names for the same dynamic path"),
  // which took prod down. The value is cosmetic here: this page resolves
  // the estimate purely from the short token inside `estimateSlug`.
  params: Promise<{ token: string; estimateSlug: string }>
}

export async function generateMetadata({
  params,
}: FriendlySharePageProps): Promise<Metadata> {
  const { estimateSlug } = await params
  const parsed = parsePublicSlugParam(estimateSlug)
  if (!parsed) {
    const { t } = createTranslator('en')
    return { title: { absolute: t('Estimate Not Found') } }
  }

  return publicEstimateMetadata(
    await loadFriendlyEstimateLock(parsed.shortToken),
    () => loadFriendlyEstimate(parsed.shortToken),
  )
}

export default async function FriendlySharePage({ params }: FriendlySharePageProps) {
  const { estimateSlug } = await params
  const parsed = parsePublicSlugParam(estimateSlug)
  if (!parsed) notFound()

  // Phase 193-02 — password gate, checked BEFORE any estimate content is
  // fetched. Resolved off the REAL share_token (PUBURL-05 discipline, same
  // as logEstimateView below) so the unlock cookie is shared with the
  // canonical /estimate/[token] route for the same estimate.
  const lock = await loadFriendlyEstimateLock(parsed.shortToken)
  if (lock.status === 'missing') notFound()
  if (lock.status === 'expired') {
    return (
      <ExpiredLinkNotice language={lock.language} />
    )
  }

  if (!(await hasPublicEstimateAccess(lock))) {
    return (
      <EstimateUnlockForm
        token={lock.shareToken}
        companyName={lock.branding.companyName}
        logoUrl={lock.branding.logoUrl}
        brandColor={lock.branding.brandColor}
      />
    )
  }

  const data = await loadFriendlyEstimate(parsed.shortToken)

  if (!data) {
    // Distinguish an expired link from a missing one, as on the canonical route.
    const linkState = await getShareLinkStateByPublicToken(parsed.shortToken)
    if (linkState === 'expired') {
      return (
        <ExpiredLinkNotice language={lock.language} />
      )
    }
    notFound()
  }

  // Fire-and-forget view log — keyed off the estimate's REAL share_token
  // (PUBURL-05), never the shortToken used to reach this page. Reuses the
  // SAME action the canonical estimate page uses — no parallel logging path.
  logEstimateView(data.realShareToken).catch(() => {
    // Silently ignore view logging failures
  })

  const alreadyResponded = !!data.estimate.client_response
  const receiptStatus = data.estimate.client_response === 'accepted' && data.estimate.signedAt
    ? await readPublicSignatureReceiptStatus({ kind: 'estimate', documentId: data.estimate.id, companyId: data.estimate.company_id })
    : null
  // Change orders + contract total, only for an accepted estimate.
  const { contract, contractLinks } = await loadPublicContract(
    data.estimate.id,
    data.estimate.client_response
  )
  const branding = await getBranding()
  const headersList = await headers()
  // PUBURL-06: the x-white-label custom-domain header has NO live producer
  // anywhere in the current request pipeline (proxy.ts/next.config.ts —
  // confirmed dead by direct verification, see 160-RESEARCH.md's
  // "Custom-domain verification finding"). Read here anyway for exact
  // structural parity with the canonical estimate page; this always
  // evaluates false today, identical to that route's actual behavior.
  const isWhiteLabel = headersList.get('x-white-label') === '1'

  // The owner previewing their own link sees a banner and is not tracked.
  const ownerPreview = await isOwnerVisit(data.estimate.company_id)

  const tenantBrandHex = data.estimate.company.brand_primary_color
  const tenantBrandTriplet =
    (tenantBrandHex ? hexToHslTriplet(tenantBrandHex) : null) ?? SYSTEM_COLORS.primaryHsl
  const brandStyle = {
    ['--platform-primary' as string]: tenantBrandTriplet,
  } as CSSProperties

  return (
    <div style={brandStyle} className="relative isolate min-h-screen">
      <main className="max-w-4xl mx-auto px-4 pb-4 pt-0">
        <EstimateView
          estimate={data.estimate}
          client={data.client}
          token={data.realShareToken}
          preparedBy={data.preparedBy}
          alreadyResponded={alreadyResponded}
          receiptStatus={receiptStatus}
          appName={branding.appName}
          whiteLabelMode={isWhiteLabel}
          ownerPreview={ownerPreview}
          contract={contract}
          contractLinks={contractLinks}
        />
      </main>
    </div>
  )
}
