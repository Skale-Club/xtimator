import type { CSSProperties } from 'react'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { recordChangeOrderView } from '@/lib/change-orders/queries'
import { isSupportedLanguage } from '@/lib/i18n/resolve-estimate-language'
import { createTranslator } from '@/lib/i18n/translator'
import { ChangeOrderView } from '@/components/share/change-order-view'
import { isOwnerVisit } from '@/lib/estimates/owner-visit'
import { getBranding } from '@/lib/platform-config'
import { hexToHslTriplet } from '@/lib/color'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { loadPublicChangeOrder } from './public-data'
import { readPublicSignatureReceiptStatus } from '@/lib/estimate/public-signature-receipt'

interface ChangeOrderPageProps {
  params: Promise<{ token: string }>
}

export async function generateMetadata({ params }: ChangeOrderPageProps): Promise<Metadata> {
  const { token } = await params
  const data = await loadPublicChangeOrder(token)
  const language = data?.estimate.language
  const { t } = createTranslator(isSupportedLanguage(language) ? language : 'en')
  if (!data) return { title: { absolute: t('Change order not found') } }
  return {
    title: { absolute: t('Change order #{number} from {company}', { number: data.changeOrder.number, company: data.company.name }) },
    description: t('Review a change order for {project}', { project: data.estimate.projectName }),
  }
}

export default async function ChangeOrderPage({ params }: ChangeOrderPageProps) {
  const { token } = await params
  const data = await loadPublicChangeOrder(token)
  if (!data) notFound()

  const { changeOrder, company } = data
  const receiptStatus = changeOrder.client_response === 'accepted' && changeOrder.hasSignature
    ? await readPublicSignatureReceiptStatus({ kind: 'change_order', documentId: changeOrder.id, companyId: company.id })
    : null

  // The owner (or a teammate) previewing their own link is not a client view.
  const ownerPreview = await isOwnerVisit(data.company.id)
  if (!ownerPreview) {
    // Fire-and-forget: a failed view count must never block the page.
    recordChangeOrderView(token).catch(() => {})
  }

  const branding = await getBranding()
  const headersList = await headers()
  const isWhiteLabel = headersList.get('x-white-label') === '1'

  const brandTriplet =
    (data.company.brand_primary_color ? hexToHslTriplet(data.company.brand_primary_color) : null) ??
    SYSTEM_COLORS.primaryHsl
  const brandStyle = { ['--platform-primary' as string]: brandTriplet } as CSSProperties

  return (
    <div style={brandStyle} className="relative isolate min-h-screen">
      <main className="mx-auto max-w-4xl px-4 pb-4 pt-0">
        <ChangeOrderView
          data={data}
          token={token}
          appName={branding.appName}
          whiteLabelMode={isWhiteLabel}
          ownerPreview={ownerPreview}
          receiptStatus={receiptStatus}
        />
      </main>
    </div>
  )
}
