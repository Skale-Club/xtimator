import 'server-only'
import { createHash } from 'node:crypto'
import { getIntegrationKey } from '@/lib/platform-config'
import { notifyOps } from '@/lib/observability/ops-alert'
import { requireServiceClient } from '@/lib/supabase/service'

type ReceiptEmail = { from: string; to: string; subject: string; text: string }
const REPLAY_WINDOW_MS = 23 * 60 * 60 * 1000

/**
 * The Stripe inbox retries failed deliveries. One permanent key per payment and
 * recipient role lets the other receipt finish independently and survive replay.
 */
export async function deliverPaymentReceipt(
  input: { companyId: string; paymentKey: string; recipient: 'business' | 'customer' },
  email: ReceiptEmail,
): Promise<void> {
  const deliveryKey = createHash('sha256')
    .update(JSON.stringify([input.companyId, input.paymentKey, input.recipient])).digest('hex')
  const db = requireServiceClient()
  const table = 'connect_payment_receipts'
  const readReceipt = async () => {
    const { data, error } = await db.from(table).select('payload_hash, requested_at, sent_at')
      .eq('delivery_key', deliveryKey).eq('company_id', input.companyId).maybeSingle()
    if (error) throw new Error('Could not read the payment receipt delivery')
    return data
  }

  let receipt = await readReceipt()
  if (receipt?.sent_at) return
  const key = await getIntegrationKey('resend')
  if (!key) throw new Error('Payment receipt delivery is awaiting Resend configuration')
  // Resend keys are bounded to a provider scope. Treat a credential change
  // like a payload change, since we cannot prove that replay is still deduped.
  const payloadHash = createHash('sha256')
    .update(JSON.stringify([key, email.from, email.to, email.subject, email.text])).digest('hex')
  if (!receipt) {
    const { error } = await db.from(table).upsert({
      delivery_key: deliveryKey,
      company_id: input.companyId,
      payload_hash: payloadHash,
    }, { onConflict: 'delivery_key', ignoreDuplicates: true })
    if (error) throw new Error('Could not reserve the payment receipt delivery')
    receipt = await readReceipt()
    if (!receipt) throw new Error('Could not confirm the payment receipt reservation')
    if (receipt.sent_at) return
  }
  const attemptedAt = Date.parse(receipt.requested_at)
  if (receipt.payload_hash !== payloadHash || !Number.isFinite(attemptedAt) || Date.now() - attemptedAt >= REPLAY_WINDOW_MS) {
    await notifyOps({
      kind: 'payment_receipt_needs_verification',
      title: 'Payment receipt delivery needs verification',
      message: `Verify the ${input.recipient} receipt for ${input.paymentKey}.`,
      severity: 'warning',
      dedupeKey: `payment-receipt-verification:${deliveryKey}`,
    })
    return
  }

  const { Resend } = await import('resend')
  const resend = new Resend(key)
  const { error, data } = await resend.emails.send(email, { idempotencyKey: `connect-payment-receipt/${deliveryKey}` })
  if (error || !data?.id) throw new Error('Resend did not confirm the payment receipt')
  const { error: writeError } = await db.from(table)
    .update({ sent_at: new Date().toISOString(), provider_message_id: data.id })
    .eq('delivery_key', deliveryKey).eq('company_id', input.companyId).is('sent_at', null)
  if (writeError) throw new Error('Could not record the accepted payment receipt')
}
