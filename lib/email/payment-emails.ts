import 'server-only'
import { getBranding } from '@/lib/platform-config'
import { formatMinorUnits } from '@/lib/money/currency'
import { customerEmailFrom, emailFrom } from '@/lib/email/sender'
import { deliverPaymentReceipt } from '@/lib/email/payment-receipt-delivery'

export interface PaymentEmailContext {
  companyId: string
  paymentKey: string
  amountCents: number
  currencyCode: string | null
  projectName: string
  estimateShareUrl: string
  businessName: string
  businessEmail: string
  customerEmail: string | null
  customerName: string | null
}

/**
 * Notification to the business owner: "You received $X — [project]".
 * Fires on every successful Connect Checkout completion when the company
 * has an email on file and Resend is configured.
 */
export async function sendPaymentReceivedEmail(
  ctx: PaymentEmailContext
): Promise<void> {
  if (!ctx.businessEmail) return
  const branding = await getBranding()
  const amount = formatMinorUnits(ctx.amountCents, ctx.currencyCode)
  await deliverPaymentReceipt({ companyId: ctx.companyId, paymentKey: ctx.paymentKey, recipient: 'business' }, {
    from: emailFrom(branding.appName),
    to: ctx.businessEmail,
    subject: `You received ${amount} — ${ctx.projectName}`,
    text: [
      `Great news!`,
      ``,
      `${ctx.customerEmail ?? 'A customer'} just paid ${amount} for "${ctx.projectName}".`,
      ``,
      `View the estimate: ${ctx.estimateShareUrl}`,
      ``,
      `Funds will settle to your Stripe account on Stripe's normal payout schedule.`,
    ].join('\n'),
  })
}

/**
 * Receipt to the customer: "Payment confirmation — $X to [business]".
 * Only fires when Stripe Checkout collected a customer email (the default).
 * The sender identifies the business and Xtimator.
 */
export async function sendPaymentReceiptEmail(
  ctx: PaymentEmailContext
): Promise<void> {
  if (!ctx.customerEmail) return
  const amount = formatMinorUnits(ctx.amountCents, ctx.currencyCode)
  await deliverPaymentReceipt({ companyId: ctx.companyId, paymentKey: ctx.paymentKey, recipient: 'customer' }, {
    from: customerEmailFrom(ctx.businessName),
    to: ctx.customerEmail,
    subject: `Payment confirmation — ${amount} to ${ctx.businessName}`,
    text: [
      `Hi${ctx.customerName ? ' ' + ctx.customerName : ''},`,
      ``,
      `Thanks for your payment.`,
      ``,
      `Amount: ${amount}`,
      `For: ${ctx.projectName}`,
      `Paid to: ${ctx.businessName}`,
      ``,
      `Your estimate: ${ctx.estimateShareUrl}`,
      ``,
      `If you have any questions about your service, please reply to this email or contact ${ctx.businessName} directly.`,
    ].join('\n'),
  })
}
