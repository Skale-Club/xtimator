'use client'

import type { PublicSignatureReceiptStatus } from '@/lib/estimate/public-signature-receipt'
import { useTranslation } from '@/lib/i18n/use-translation'

const messages: Record<PublicSignatureReceiptStatus, string> = {
  pending: 'Your signed-copy email is queued. Reload this page to check its status.',
  provider_accepted: 'The email service accepted your signed-copy email. Check your inbox.',
  unavailable: 'Email delivery of your signed copy is unavailable.',
}

export function SignatureReceiptNotice({ status, className }: {
  status: PublicSignatureReceiptStatus | null
  className?: string
}) {
  const { t } = useTranslation()
  if (!status || !messages[status]) return null
  return <p role="status" className={className}>{t(messages[status])}</p>
}
