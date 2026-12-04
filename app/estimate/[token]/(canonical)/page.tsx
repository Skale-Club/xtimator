import type { CSSProperties } from 'react'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { getShareLinkState } from '@/lib/queries/share'
import { logEstimateView } from '../actions'
import { loadPublicContract } from '../contract-links'
import { hasPublicEstimateAccess, loadCanonicalEstimate, loadCanonicalEstimateLock, publicEstimateMetadata } from '../public-data'
import { EstimateView } from '@/components/share/estimate-view'
import { isOwnerVisit } from '@/lib/estimates/owner-visit'
import { ExpiredLinkNotice } from '@/components/share/expired-link-notice'
import { EstimateUnlockForm } from '@/components/share/estimate-unlock-form'
import { getBranding } from '@/lib/platform-config'
import { hexToHslTriplet } from '@/lib/color'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { readPublicSignatureReceiptStatus } from '@/lib/estimate/public-signature-receipt'

interface SharePageProps {
  params: Promise<{ token: string }>
}

export async function generateMetadata({
  params,
}: SharePageProps): Promise<Metadata> {
  const { token } = await params

  return publicEstimateMetadata(await loadCanonicalEstimateLock(token), () => loadCanonicalEstimate(token))
}

export default async function SharePage({ params }: SharePageProps) {
  const { token } = await params

  // Phase 193-02 — password gate, checked BEFORE any estimate content,
  // metadata, or signed photo URL is produced. getShareLockCheck only ever
  // selects share_password_hash/share_expires_at/language/company_id (plus
  // branding, only when a password is actually set) -- the full
  // getEstimateByShareToken fetch below never runs while locked.
  const lock = await loadCanonicalEstimateLock(token)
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

  const data = await loadCanonicalEstimate(token)

  if (!data) {
    // Distinguish an expired link from a genuinely missing one so the recipient
    // gets a helpful message (and knows to ask for a fresh link) rather than a 404.
    const linkState = await getShareLinkState(token)
    if (linkState === 'expired') {
      return (
        <ExpiredLinkNotice language={lock.language} />
      )
    }
    notFound()
  }

  // Log the view event (fire-and-forget, don't block render)
  logEstimateView(token).catch(() => {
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
  const isWhiteLabel = headersList.get('x-white-label') === '1'

  // Phase 71-09: inject tenant brand color as --platform-primary so the
  // forced-light scope cascades it into --primary, which gradient-brand +
  // gradient-hero consume via hsl(var(--primary)). RESEARCH G6 + G7.
  // The owner previewing their own link sees a banner and is not tracked.
  const ownerPreview = await isOwnerVisit(data.estimate.company_id)

  const tenantBrandHex = data.estimate.company.brand_primary_color
  const tenantBrandTriplet =
    (tenantBrandHex ? hexToHslTriplet(tenantBrandHex) : null) ??
    SYSTEM_COLORS.primaryHsl
  const brandStyle = {
    ['--platform-primary' as string]: tenantBrandTriplet,
  } as CSSProperties

  return (
    <div style={brandStyle} className="relative isolate min-h-screen">
      <main className="max-w-4xl mx-auto px-4 pb-4 pt-0">
        <EstimateView
          estimate={data.estimate}
          client={data.client}
          token={token}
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
