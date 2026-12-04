import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { signatureReceiptDeliveryEnabled, type SignatureReceiptRequest } from '@/lib/estimate/signature-receipt'
import { requireServiceClient } from '@/lib/supabase/service'

export type PublicSignatureReceiptStatus = 'pending' | 'provider_accepted' | 'unavailable'
const RECEIPT_STATUS_TIMEOUT_MS = 1_500

/** Read only after the caller has authorized access to a signed document. */
export async function readPublicSignatureReceiptStatus(
  { kind, documentId, companyId }: SignatureReceiptRequest,
  serviceClient?: SupabaseClient,
): Promise<PublicSignatureReceiptStatus | null> {
  try {
    if (!signatureReceiptDeliveryEnabled()) return null

    const supabase = serviceClient ?? requireServiceClient()
    const { data, error } = await supabase.from('signature_receipt_outbox')
      .select('state, provider_message_id')
      .eq('kind', kind)
      .eq('document_id', documentId)
      .eq('company_id', companyId)
      .abortSignal(AbortSignal.timeout(RECEIPT_STATUS_TIMEOUT_MS))
      .maybeSingle()
    if (error || !data) return null

    switch (data.state) {
      case 'pending': return 'pending'
      case 'sent': return data.provider_message_id?.trim() ? 'provider_accepted' : 'unavailable'
      case 'skipped':
      case 'failed': return 'unavailable'
      default: return null
    }
  } catch {
    return null
  }
}
