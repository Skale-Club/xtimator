import 'server-only'
import { requireServiceClient } from '@/lib/supabase/service'
import { createConnectInvoice, readConnectInvoice } from '@/lib/billing/invoice-service'

type IssueRequest = Parameters<typeof createConnectInvoice>[0]
export type InvoiceReservation = {
  id: string; company_id: string; estimate_id: string; created_at: string
  stripe_account_id: string | null; stripe_invoice_id: string | null
  stripe_issue_request: IssueRequest | null
  stripe_send_requested_at?: string | null
}

export async function reserveConnectInvoice(row: Record<string, unknown>, depositCents: number, totalCents: number): Promise<InvoiceReservation> {
  const { data, error } = await requireServiceClient().rpc('reserve_connect_invoice', {
    p_row: row, p_deposit_cents: depositCents, p_expected_total_cents: totalCents,
  })
  if (error || !data?.id) throw new Error('The contract invoicing changed. Refresh and try again.')
  return data as InvoiceReservation
}

/** Retain the row on EVERY uncertain outcome; the same snapshot is resumed. */
export async function issueReservedInvoice(row: InvoiceReservation) {
  const svc = requireServiceClient()
  const result = row.stripe_issue_request
    ? await createConnectInvoice({
        ...row.stripe_issue_request,
        existingInvoiceId: row.stripe_invoice_id,
        createdAt: row.created_at,
        sendRequestedAt: row.stripe_send_requested_at,
        onSendRequested: async (requestedAt) => {
          const { data, error } = await svc.rpc('record_connect_invoice_send_request', {
            p_invoice_id: row.id,
            p_company_id: row.company_id,
            p_requested_at: requestedAt,
          })
          if (error || !data) throw new Error('Could not record invoice delivery; the reservation was retained')
          return data as string
        },
        onProgress: async (progress) => {
          const { error } = await svc.from('invoices').update({
            stripe_invoice_id: progress.stripeInvoiceId,
            ...(progress.stripeCustomerId ? { stripe_customer_id: progress.stripeCustomerId } : {}),
          }).eq('id', row.id).eq('company_id', row.company_id).eq('status', 'draft')
          if (error) throw new Error('Could not save invoice progress; the reservation was retained')
        },
      })
    : await readLegacyReservation(row)
  if (result.status === 'draft') throw new Error('Stripe has not finalized this invoice; retry the reservation.')
  const { error } = await svc.from('invoices').update({
    status: result.status,
    ...(result.paidAt ? { paid_at: result.paidAt } : {}),
    stripe_invoice_id: result.stripeInvoiceId,
    ...(result.stripeCustomerId ? { stripe_customer_id: result.stripeCustomerId } : {}),
    hosted_invoice_url: result.hostedInvoiceUrl, invoice_pdf_url: result.invoicePdfUrl,
    updated_at: new Date().toISOString(),
  }).eq('id', row.id).eq('company_id', row.company_id).eq('status', 'draft')
  // Do not overwrite a paid/void webhook that arrived while Stripe responded.
  if (error) throw new Error('The invoice exists in Stripe. Its status is being recovered; do not issue another.')
  return { status: result.status, hostedInvoiceUrl: result.hostedInvoiceUrl, invoicePdfUrl: result.invoicePdfUrl }
}

/** Older reservations may have a known remote invoice but no issuance snapshot. */
async function readLegacyReservation(row: InvoiceReservation) {
  const needsVerification = 'This invoice needs support verification before it can be replaced.'
  if (!row.stripe_account_id || !row.stripe_invoice_id) throw new Error(needsVerification)
  const invoice = await readConnectInvoice(row.stripe_account_id, row.stripe_invoice_id)
  if (!['paid', 'void', 'uncollectible'].includes(invoice.status)) throw new Error(needsVerification)
  return invoice
}
