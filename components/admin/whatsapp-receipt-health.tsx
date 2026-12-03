import { Card } from '@/components/ui/card'
import { T } from '@/components/i18n/t'
import { getPendingWhatsAppReceipts } from '@/lib/billing/messaging-cost'

export async function WhatsAppReceiptHealth() {
  const receipts = await getPendingWhatsAppReceipts().catch(() => null)
  return (
    <Card variant="glass" className="space-y-3 p-5">
      <h2 className="text-lg font-semibold"><T>WhatsApp receipt reconciliation</T></h2>
      {receipts === null ? (
        <p role="alert" className="text-sm text-destructive"><T>Could not check WhatsApp receipts.</T></p>
      ) : receipts.length === 0 ? (
        <p className="text-sm text-muted-foreground"><T>No overdue WhatsApp receipts.</T></p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            <T>Check the corresponding send and pricing in Meta before adjusting credits.</T>
          </p>
          <ul className="space-y-2 text-sm">
            {receipts.map((receipt) => (
              <li key={receipt.reference} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <code>{receipt.reference}</code>
                <time dateTime={receipt.received_at} className="text-muted-foreground">
                  {new Date(receipt.received_at).toISOString().slice(0, 16).replace('T', ' ')} UTC
                </time>
                <T text={receipt.reason === 'missing_send' ? 'Missing send record' : 'Awaiting pricing'} />
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}
