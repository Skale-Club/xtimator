import { isLiveStripeEnvironment } from '@/lib/billing/stripe-environment'
import type { requireServiceClient } from '@/lib/supabase/service'
import { Card } from '@/components/ui/card'
import { T } from '@/components/i18n/t'

export async function StripePaymentStatus({ db }: { db: ReturnType<typeof requireServiceClient> }) {
  const environment = isLiveStripeEnvironment() ? 'live' : 'test'
  const [report, events, operations] = await Promise.all([
    db.from('stripe_reconciliation_state').select('updated_at,discrepancies')
      .eq('environment', environment).maybeSingle(),
    db.from('processed_stripe_events').select('event_id,stripe_event_type,updated_at,attempts')
      .neq('status', 'completed').order('updated_at').limit(20),
    db.from('billing_operations').select('id,kind,company_id,stripe_object_id,created_at')
      .in('status', ['pending', 'checkout']).order('created_at').limit(20),
  ])
  const issues = (report.data?.discrepancies ?? []) as { reference: string; kind: string; companyId?: string }[]
  return (
    <Card variant="glass" className="space-y-3 p-4 md:p-6">
      <h2 className="font-semibold"><T>Stripe reconciliation</T> ({environment})</h2>
      <p className="text-sm text-muted-foreground">
        <T>Last completed comparison</T> {report.data?.updated_at ?? <T>Awaiting first comparison</T>}
      </p>
      {(report.error || events.error || operations.error) && (
        <p role="status" className="text-sm text-destructive"><T>Some payment records are temporarily unavailable.</T></p>
      )}
      {issues.length > 0 && (
        <ul className="space-y-1 break-all text-sm">
          {issues.slice(0, 20).map(issue => (
            <li key={`${issue.kind}:${issue.reference}`}>{issue.kind} · {issue.reference} {issue.companyId}</li>
          ))}
        </ul>
      )}
      {events.data && events.data.length > 0 && (
        <details>
          <summary><T>Events awaiting recovery</T></summary>
          <ul className="space-y-1 break-all text-sm">
            {events.data.map(row => (
              <li key={row.event_id}>{row.stripe_event_type} · {row.event_id} · <T values={{ count: row.attempts }}>{'{count} attempts'}</T> · {row.updated_at}</li>
            ))}
          </ul>
        </details>
      )}
      {operations.data && operations.data.length > 0 && (
        <details>
          <summary><T>Open payment attempts</T></summary>
          <ul className="space-y-1 break-all text-sm">
            {operations.data.map(row => (
              <li key={row.id}>{row.kind} · {row.stripe_object_id ?? row.id} · {row.company_id} · {row.created_at}</li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  )
}
