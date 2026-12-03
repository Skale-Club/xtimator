import { requireServiceClient } from '@/lib/supabase/service'
import { Card } from '@/components/ui/card'
import { T } from '@/components/i18n/t'
import { WhatsAppReplayButton } from './whatsapp-replay-button'

async function loadHealth() {
  const svc = requireServiceClient()
  const overdueAt = new Date(Date.now() - 10 * 60_000).toISOString()
  const replayCutoff = new Date(Date.now() - 7 * 86400_000).toISOString()
  const [webhooks, batches, failedWebhooks, failedBatches, estimateReplies, notifications, replayWebhooks, replayBatches] = await Promise.all([
    svc.from('whatsapp_webhook_inbox').select('id', { count: 'exact', head: true })
      .in('state', ['pending', 'processing']).lt('created_at', overdueAt),
    svc.from('whatsapp_ingress_batches').select('id', { count: 'exact', head: true })
      .in('state', ['pending', 'processing']).lt('created_at', overdueAt),
    svc.from('whatsapp_webhook_inbox').select('id', { count: 'exact', head: true })
      .eq('state', 'failed').gte('completed_at', replayCutoff),
    svc.from('whatsapp_ingress_batches').select('id', { count: 'exact', head: true })
      .eq('state', 'failed').gte('completed_at', replayCutoff),
    svc.from('whatsapp_estimate_replies').select('attempt_id', { count: 'exact', head: true })
      .or(`status.eq.unverified,and(status.eq.dispatching,updated_at.lt.${overdueAt})`),
    svc.from('notification_channel_send_claims').select('event_id', { count: 'exact', head: true })
      .eq('channel', 'whatsapp').eq('status', 'needs_review'),
    svc.from('whatsapp_webhook_inbox').select('id, completed_at').eq('state', 'failed')
      .gte('completed_at', replayCutoff).neq('payload', '{}').order('completed_at', { ascending: false }).limit(10),
    svc.from('whatsapp_ingress_batches').select('id, completed_at').eq('state', 'failed')
      .gte('completed_at', replayCutoff).is('payload_cleared_at', null).order('completed_at', { ascending: false }).limit(10),
  ])
  const counts = [
    { label: 'Overdue inbound items', count: (webhooks.count ?? 0) + (batches.count ?? 0) },
    { label: 'Inbound items with retries exhausted', count: (failedWebhooks.count ?? 0) + (failedBatches.count ?? 0) },
    { label: 'Estimate replies awaiting provider verification', count: estimateReplies.count ?? 0 },
    { label: 'Notifications awaiting provider verification', count: notifications.count ?? 0 },
  ]
  const unavailable = [webhooks, batches, failedWebhooks, failedBatches, estimateReplies, notifications].some(result => result.error)
  const replayUnavailable = Boolean(replayWebhooks.error || replayBatches.error)
  const replays = [
    ...(replayWebhooks.data ?? []).map(row => ({ ...row, kind: 'webhook' })),
    ...(replayBatches.data ?? []).map(row => ({ ...row, kind: 'batch' })),
  ].filter((row): row is typeof row & { completed_at: string } => Boolean(row.completed_at))
    .sort((a, b) => b.completed_at.localeCompare(a.completed_at)).slice(0, 10)
  return { counts, unavailable, replayUnavailable, replays }
}

export async function WhatsAppOperationsHealth() {
  const { counts, unavailable, replayUnavailable, replays } = await loadHealth()
  return (
    <Card variant="glass" className="space-y-3 p-5">
      <h2 className="text-lg font-semibold"><T>WhatsApp operations</T></h2>
      {unavailable ? <p role="alert" className="text-sm text-destructive"><T>WhatsApp operations data could not be loaded.</T></p> : (
        <dl className="grid gap-3 text-sm md:grid-cols-2">
          {counts.map(({ label, count }) => (
            <div key={label} className="flex items-baseline justify-between gap-2 rounded-md border p-3">
              <dt><T text={label} /></dt>
              <dd className="font-mono tabular-nums">{count}</dd>
            </div>
          ))}
        </dl>
      )}
      {replayUnavailable ? <p role="alert" className="text-sm text-destructive"><T>Failed inbound records could not be loaded.</T></p> : replays.length > 0 && (
        <ul className="divide-y rounded-md border px-3">
          {replays.map(({ kind, id, completed_at }) => (
            <li key={`${kind}:${id}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div>
                {kind === 'webhook' ? <T>Webhook delivery</T> : <T>Inbound message batch</T>}{' '}
                <code title={id}>{id.slice(0, 12)}…</code>{' · '}
                <time dateTime={completed_at}>{new Date(completed_at).toISOString()}</time>
              </div>
              <WhatsAppReplayButton kind={kind} id={id} failedAt={completed_at} />
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-muted-foreground"><T>Check the Meta send history before replaying an unverified send. Failed inbound payloads expire after seven days.</T></p>
    </Card>
  )
}
