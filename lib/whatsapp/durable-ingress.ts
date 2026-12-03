import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { requireServiceClient } from '@/lib/supabase/service'
import { inngest } from '@/lib/inngest/client'
import { stageInboundMessage, type QueuedPhone } from '@/lib/whatsapp/stage-inbound'
import { applyTemplateStatusUpdate } from '@/lib/whatsapp/template-status'
import { applyWhatsAppStatuses } from '@/lib/billing/messaging-cost'
import { findActiveWhatsAppSender } from '@/lib/whatsapp/account-registry'
import { planDurableInboundRoute, processDurableInboundBatch, type DurableInboundRoute } from '@/lib/whatsapp/handler'
import type { WhatsAppMessage, WhatsAppPayload } from '@/lib/whatsapp/types'
import { notifyOps } from '@/lib/observability/ops-alert'
import { getWhatsAppPlatformConfig } from '@/lib/platform-config'
import { assertCompanyWritable } from '@/lib/demo/guard'
import { isWhatsAppRolloutRecipientAllowed } from '@/lib/whatsapp/outbound-guard'

export const EVENT_WHATSAPP_WEBHOOK = 'whatsapp/webhook.accepted' as const
export const EVENT_WHATSAPP_INGRESS_BATCH = 'whatsapp/ingress.ready' as const
const MAX_ATTEMPTS = 20
const PAYLOAD_RETENTION_MS = 7 * 86400_000

function failureState(attempts: number, lastError: string) {
  const now = Date.now()
  const terminal = attempts >= MAX_ATTEMPTS
  const delay = Math.min(900_000, 30_000 * 2 ** Math.max(0, attempts - 1))
  return {
    state: terminal ? 'failed' : 'pending',
    completed_at: terminal ? new Date(now).toISOString() : null,
    lease_token: null,
    lease_until: null,
    next_attempt_at: new Date(now + delay).toISOString(),
    last_error: lastError,
  }
}

/** The only ACK boundary: a committed service-only row, not an in-process callback. */
export async function acceptWhatsAppWebhook(rawBody: string, payload: WhatsAppPayload): Promise<string> {
  const id = createHash('sha256').update(rawBody).digest('hex')
  const { error } = await requireServiceClient().from('whatsapp_webhook_inbox')
    .upsert({ id, payload }, { onConflict: 'id', ignoreDuplicates: true })
  if (error) throw new Error('WhatsApp webhook persistence unavailable')
  // If Inngest is unavailable the minute recovery worker will publish this row.
  try { await inngest.send({ name: EVENT_WHATSAPP_WEBHOOK, id: `wa-hook-${id}`, data: { inboxId: id } }) }
  catch { console.warn('[WhatsApp] accepted webhook awaiting queue recovery', { inboxId: id }) }
  return id
}

export async function processWhatsAppWebhook(inboxId: string): Promise<void> {
  const svc = requireServiceClient()
  const lease = randomUUID()
  const claim = await svc.rpc('claim_whatsapp_webhook', { p_id: inboxId, p_lease_token: lease })
  if (claim.error) throw new Error('WhatsApp webhook claim failed')
  if (!claim.data) return
  let attempts = 1
  try {
    const { data: inbox, error: inboxError } = await svc.from('whatsapp_webhook_inbox')
      .select('attempts, created_at, replay_requested_at').eq('id', inboxId).eq('lease_token', lease).maybeSingle()
    if (inboxError || !inbox) throw new Error('WhatsApp webhook attempt lookup failed')
    attempts = inbox.attempts
    const manualReplay = Boolean(inbox.replay_requested_at)
    const recovering = attempts > 1 || manualReplay
    const payload = claim.data as WhatsAppPayload
    const config = await getWhatsAppPlatformConfig()
    if (!config.phoneNumberId || !config.wabaId) throw new Error('WhatsApp inbound target is not configured')
    const phones = new Map<string, QueuedPhone>()
    const failures: unknown[] = []
    // Every change is independent: statuses/templates never short-circuit inbound.
    for (const entry of payload.entry ?? []) {
      // The app secret may sign deliveries for several WABAs. A valid signature
      // does not authorize this application's tools for a different destination.
      if (entry.id !== config.wabaId) continue
      for (const change of entry.changes ?? []) {
        const value = change.value
        const platformPhone = value?.metadata?.phone_number_id === config.phoneNumberId
        if (platformPhone && value?.statuses?.length) {
          try { await applyWhatsAppStatuses(value.statuses, { strict: true }) }
          catch (error) { failures.push(error) }
        }
        const loose = change as unknown as { field?: string; value?: Record<string, unknown> }
        if (loose.field === 'message_template_status_update' && loose.value) {
          const v = loose.value
          try { await applyTemplateStatusUpdate({
            message_template_id: ['string', 'number'].includes(typeof v.message_template_id) ? String(v.message_template_id) : undefined,
            template_name: typeof v.message_template_name === 'string' ? v.message_template_name : undefined,
            language: typeof v.message_template_language === 'string' ? v.message_template_language : undefined,
            event: String(v.event ?? ''),
            reason: typeof v.reason === 'string' ? v.reason : undefined,
            eventTime: entry.time,
          }) } catch (error) { failures.push(error) }
        }
        // Staging is quick; all messages enter durable storage before debounce.
        for (const message of platformPhone ? value?.messages ?? [] : []) {
          try {
            const phone = await stageInboundMessage(message, value, { recovering, acceptedAt: inbox.created_at, manualReplay })
            if (phone) phones.set(`${phone.companyId}:${phone.ownerPhone}`, phone)
          } catch (error) { failures.push(error) }
        }
      }
    }
    for (const phone of phones.values()) {
      try { await inngest.send({ name: EVENT_WHATSAPP_INGRESS_BATCH, data: phone }) }
      catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'WhatsApp webhook items pending retry')
    const done = await svc.from('whatsapp_webhook_inbox').update({
      state: 'complete', completed_at: new Date().toISOString(), lease_token: null, lease_until: null, last_error: null,
    }).eq('id', inboxId).eq('lease_token', lease)
    if (done.error) throw new Error('WhatsApp webhook completion failed')
  } catch (error) {
    const failed = await svc.from('whatsapp_webhook_inbox').update(failureState(attempts, 'processing_failed'))
      .eq('id', inboxId).eq('lease_token', lease)
    if (failed.error) throw new Error('WhatsApp webhook retry checkpoint failed', { cause: error })
    throw error
  }
}

interface ClaimedBatch {
  id: string
  companyId: string
  ownerPhone: string
  senderUserId: string | null
  attempts?: number
  route?: DurableInboundRoute | null
  createdAt?: string
  replayRequestedAt?: string | null
  entries: Array<{ message: WhatsAppMessage; senderUserId: string | null }>
}

export async function processWhatsAppIngressBatch(phone: QueuedPhone): Promise<void> {
  if (await assertCompanyWritable(phone.companyId)) return
  const svc = requireServiceClient()
  const lease = randomUUID()
  const claim = await svc.rpc('claim_whatsapp_ingress_batch', {
    p_company_id: phone.companyId, p_owner_phone: phone.ownerPhone, p_lease_token: lease,
  })
  if (claim.error) throw new Error('WhatsApp batch claim failed')
  if (!claim.data) return
  const batch = claim.data as ClaimedBatch
  try {
    const sender = isWhatsAppRolloutRecipientAllowed(batch.ownerPhone, batch.companyId)
      ? await findActiveWhatsAppSender(batch.ownerPhone, { throwOnError: true })
      : null
    const valid = sender && sender.companyId === batch.companyId &&
      batch.entries.every(e => e.senderUserId === sender.userId)
    if (!valid) {
      const revoked = await svc.from('whatsapp_ingress_batches').update({ state: 'revoked',
        completed_at: new Date().toISOString(), lease_token: null, lease_until: null,
      }).eq('id', batch.id).eq('lease_token', lease)
      if (revoked.error) throw new Error('WhatsApp revoked batch update failed')
      return
    }
    const messages = batch.entries.map(e => e.message)
    let route = batch.route
    if (route && batch.replayRequestedAt && (!batch.createdAt || Date.now() - Date.parse(batch.createdAt) >= 23 * 60 * 60_000)) {
      const expired = await svc.from('whatsapp_ingress_batches').update({
        ...failureState(MAX_ATTEMPTS, 'replay_dedup_expired'),
        attempts: MAX_ATTEMPTS,
      }).eq('id', batch.id).eq('lease_token', lease)
      if (expired.error) throw new Error('WhatsApp expired replay checkpoint failed')
      return
    }
    if (!route) {
      route = await planDurableInboundRoute(messages, batch.companyId, batch.ownerPhone, svc)
      // A route is immutable once dispatched. Retrying after a failed completion
      // cannot reinterpret an old audio/photo burst as edits to its new draft.
      const saved = await svc.from('whatsapp_ingress_batches').update({ dispatch_route: route })
        .eq('id', batch.id).eq('lease_token', lease).is('dispatch_route', null).select('id').maybeSingle()
      if (saved.error || !saved.data) throw new Error('WhatsApp batch route checkpoint failed')
    }
    await processDurableInboundBatch(messages, batch.companyId,
      batch.ownerPhone.slice(1), svc, { batchKey: `wa-ingress-${batch.id}`, senderUserId: sender.userId, route })
    const done = await svc.from('whatsapp_ingress_batches').update({ state: 'complete',
      completed_at: new Date().toISOString(), lease_token: null, lease_until: null, last_error: null,
    }).eq('id', batch.id).eq('lease_token', lease)
    if (done.error) throw new Error('WhatsApp batch completion failed')
  } catch (error) {
    const failed = await svc.from('whatsapp_ingress_batches').update(failureState(batch.attempts ?? 1, 'dispatch_failed'))
      .eq('id', batch.id).eq('lease_token', lease)
    if (failed.error) throw new Error('WhatsApp batch retry checkpoint failed', { cause: error })
    throw error
  }
}

export async function recoverWhatsAppIngress(): Promise<void> {
  const svc = requireServiceClient()
  const now = new Date().toISOString()
  const hooks = await svc.from('whatsapp_webhook_inbox').select('id')
    .in('state', ['pending', 'processing']).lte('next_attempt_at', now)
    .or(`state.eq.pending,lease_until.lt.${now}`).order('next_attempt_at').order('created_at').limit(100)
  if (hooks.error) throw new Error('WhatsApp pending webhook recovery read failed')
  const phones = await svc.rpc('due_whatsapp_ingress_phones', { p_limit: 100 })
  if (phones.error) throw new Error('WhatsApp pending message recovery read failed')
  // Unique minute identity permits recovery after a previously exhausted run.
  const minute = Math.floor(Date.now() / 60_000)
  const hookEvents = (hooks.data ?? []).map(hook => ({ name: EVENT_WHATSAPP_WEBHOOK,
    id: `wa-hook-recover-${hook.id}-${minute}`, data: { inboxId: hook.id } }))
  const phoneEvents = ((phones.data ?? []) as Array<{ company_id: string; owner_phone: string }>).map(phone => ({
      name: EVENT_WHATSAPP_INGRESS_BATCH,
      id: `wa-batch-recover-${phone.company_id}-${phone.owner_phone}-${minute}`,
      data: { companyId: phone.company_id, ownerPhone: phone.owner_phone },
  }))
  const published = await Promise.allSettled([
    hookEvents.length ? inngest.send(hookEvents) : Promise.resolve(),
    phoneEvents.length ? inngest.send(phoneEvents) : Promise.resolve(),
  ])
  // Retain message-ID tombstones for dedup. Clear completed payloads after seven
  // days so the recovery inbox does not become an unbounded copy of private media.
  const cutoff = new Date(Date.now() - PAYLOAD_RETENTION_MS).toISOString()
  const clean = await svc.from('whatsapp_webhook_inbox').update({ payload: {} })
    .in('state', ['complete', 'failed']).lt('completed_at', cutoff).neq('payload', '{}')
  if (clean.error) throw new Error('WhatsApp webhook payload retention failed')
  const cleared = await svc.rpc('clear_whatsapp_terminal_batches', { p_limit: 1000 })
  if (cleared.error) throw new Error('WhatsApp terminal batch retention failed')
  const oldWork = new Date(Date.now() - 10 * 60_000).toISOString()
  const stuck = await svc.from('whatsapp_webhook_inbox').select('id', { count: 'exact', head: true })
    .or(`and(state.in.(pending,processing),or(attempts.gte.5,created_at.lt.${oldWork})),and(state.eq.failed,completed_at.gte.${cutoff})`)
  if (stuck.error) throw new Error('WhatsApp retry health read failed')
  const stuckBatches = await svc.from('whatsapp_ingress_batches').select('id', { count: 'exact', head: true })
    .or(`and(state.in.(pending,processing),or(attempts.gte.5,created_at.lt.${oldWork})),and(state.eq.failed,completed_at.gte.${cutoff})`)
  if (stuckBatches.error) throw new Error('WhatsApp batch health read failed')
  const pendingCount = (stuck.count ?? 0) + (stuckBatches.count ?? 0)
  if (pendingCount) await notifyOps({ kind: 'pipeline_stuck', severity: 'warning',
    title: 'WhatsApp inbound recovery needs attention',
    message: `${pendingCount} deliveries or batches are overdue or have failed at least five attempts. Terminal payloads are kept for seven days.`,
    dedupeKey: 'whatsapp-ingress-recovery', suppressWindowSec: 3600,
  })
  if (published.some(result => result.status === 'rejected')) throw new Error('WhatsApp recovery queue publication failed')
}
