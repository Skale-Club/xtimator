import 'server-only'
import { requireServiceClient } from '@/lib/supabase/service'
import {
  getBillingConfig,
  DEFAULT_MESSAGING_RATES,
  type MessagingRates,
  type WhatsAppCategory,
} from '@/lib/billing/billing-config'
import {
  estimateSmsSegments,
  marketFromPhone,
  recordMessagingEvent,
  resolveBillable,
  type MessagingMeta,
} from '@/lib/billing/messaging-events'

/**
 * Phase 2b: pricing of the messages we send (rates come from billing_config, so
 * the super-admin can retune them without a deploy) and the delivery-status
 * handling that turns a WhatsApp row from "sent, cost unknown" into "delivered,
 * cost known". The USD figures are PLACEHOLDERS (see DEFAULT_MESSAGING_RATES).
 */

function rateOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}

/** USD for one DELIVERED WhatsApp message. Falls back market -> 'default' -> built-in defaults. */
export function whatsappCostUsd(
  rates: MessagingRates | undefined,
  market: string,
  category: string
): number {
  const cat = category as WhatsAppCategory
  const fromMarket = rateOrNull(rates?.whatsapp?.[market]?.[cat])
  if (fromMarket != null) return fromMarket
  const fromDefault = rateOrNull(rates?.whatsapp?.default?.[cat])
  if (fromDefault != null) return fromDefault
  return (
    rateOrNull(DEFAULT_MESSAGING_RATES.whatsapp.default[cat]) ??
    DEFAULT_MESSAGING_RATES.whatsapp.default.service ??
    0
  )
}

/** USD for an SMS: segments x the per-segment rate of the destination country. */
export function smsCostUsd(rates: MessagingRates | undefined, country: string, segments: number): number {
  const perSegment =
    rateOrNull(rates?.sms?.[country]) ??
    rateOrNull(rates?.sms?.default) ??
    DEFAULT_MESSAGING_RATES.sms.default
  return perSegment * Math.max(1, segments)
}

/** USD for one email. */
export function emailCostUsd(rates: MessagingRates | undefined): number {
  return rateOrNull(rates?.emailUsd) ?? DEFAULT_MESSAGING_RATES.emailUsd
}

/** Record an SMS we sent (call only after the provider accepted it). Never throws. */
export async function recordSmsSent(input: {
  to: string
  body: string
  sid?: string | null
  numSegments?: number | null
  meta: MessagingMeta
}): Promise<void> {
  try {
    const cfg = await getBillingConfig()
    const market = marketFromPhone(input.to)
    const segments =
      input.numSegments != null && input.numSegments > 0
        ? Math.round(input.numSegments)
        : estimateSmsSegments(input.body)
    await recordMessagingEvent({
      companyId: input.meta.companyId ?? null,
      channel: 'sms',
      provider: 'twilio',
      providerMessageId: input.sid ?? null,
      purpose: input.meta.purpose,
      billable: resolveBillable(input.meta),
      market,
      units: segments,
      costUsd: smsCostUsd(cfg.messagingRates, market, segments),
      status: 'sent',
    })
  } catch (err) {
    console.warn('[messaging-cost] recordSmsSent failed:', err instanceof Error ? err.message : String(err))
  }
}

/** Record an email we sent (call only after the provider accepted it). Never throws. */
export async function recordEmailSent(input: {
  id?: string | null
  meta: MessagingMeta
}): Promise<void> {
  try {
    const cfg = await getBillingConfig()
    await recordMessagingEvent({
      companyId: input.meta.companyId ?? null,
      channel: 'email',
      provider: 'resend',
      providerMessageId: input.id ?? null,
      purpose: input.meta.purpose,
      billable: resolveBillable(input.meta),
      costUsd: emailCostUsd(cfg.messagingRates),
      status: 'sent',
    })
  } catch (err) {
    console.warn('[messaging-cost] recordEmailSent failed:', err instanceof Error ? err.message : String(err))
  }
}

/** One entry of a Meta webhook statuses[] array. */
export type WhatsAppStatusEntry = {
  id: string
  status: string
  timestamp?: string
  recipient_id?: string
  biz_opaque_callback_data?: string
  pricing?: {
    billable?: boolean
    pricing_model?: string
    category?: string
    type?: string
  }
  errors?: Array<{ code?: number; title?: string; message?: string }>
}

const FREE_PRICING_TYPES: ReadonlySet<string> = new Set(['free_customer_service', 'free_entry_point'])
const META_STATUSES = new Set(['sent', 'delivered', 'read', 'failed'])

function providerTime(timestamp?: string): string {
  const seconds = typeof timestamp === 'string' && /^\d+$/.test(timestamp) ? Number(timestamp) : 0
  return seconds > 0 && seconds < 253_402_300_800
    ? new Date(seconds * 1000).toISOString()
    : new Date().toISOString()
}

/** Snapshot the applicable price matrix while the receipt arrives. A late local
 * send record can supply the market/category fallback without a second quote
 * against potentially changed rates. */
function snapshotRates(rates: MessagingRates, category: string | null) {
  const markets = new Set(['default', 'US', 'BR', ...Object.keys(rates.whatsapp)])
  const categories = new Set(['marketing', 'utility', 'authentication', 'service'])
  if (category) categories.add(category)
  for (const configuredRates of Object.values(rates.whatsapp)) {
    for (const key of Object.keys(configuredRates)) categories.add(key)
  }
  return Object.fromEntries([...markets].map((market) => [
    market,
    Object.fromEntries([...categories].map((key) => [key, whatsappCostUsd(rates, market, key)])),
  ]))
}

/** Persist every exact Meta ID before applying the receipt to existing records.
 * SQL applies the same rules when the inbox or ledger row arrives after the callback. */
export async function applyWhatsAppStatus(entry: WhatsAppStatusEntry, options: { strict?: boolean } = {}): Promise<void> {
  if (typeof entry?.id !== 'string' || !entry.id.length || entry.id.length > 512 || !META_STATUSES.has(entry.status)) return
  try {
    const svc = requireServiceClient()
    const category = typeof entry.pricing?.category === 'string' && /^[a-z_]{1,50}$/.test(entry.pricing.category)
      ? entry.pricing.category
      : null
    const freeType = typeof entry.pricing?.type === 'string' && FREE_PRICING_TYPES.has(entry.pricing.type)
    const free = freeType || entry.pricing?.billable === false
      ? true
      : entry.pricing?.billable === true || (entry.pricing?.type === 'regular') ? false : null
    // A read without pricing can arrive before the delivered callback. Advance
    // the inbox immediately and wait for pricing before locking in a credit cost.
    const priceNow = entry.status === 'delivered' || (entry.status === 'read' && (category !== null || free !== null))
    const title = entry.errors?.[0]?.title
    const rates = priceNow && free !== true ? snapshotRates((await getBillingConfig()).messagingRates, category) : null
    const { error } = await svc.rpc('whatsapp_apply_provider_receipt', {
      p_message_id: entry.id,
      p_status: entry.status,
      p_delivered_at: priceNow ? providerTime(entry.timestamp) : null,
      p_market: typeof entry.recipient_id === 'string' && entry.recipient_id ? marketFromPhone(entry.recipient_id) : null,
      p_category: category,
      p_free: free,
      p_rates: rates,
      p_error_message: entry.status === 'failed' && typeof title === 'string' ? title.slice(0, 160) : null,
    })
    if (error) throw new Error('WhatsApp status database operation failed')
    const marker = typeof entry.biz_opaque_callback_data === 'string'
      ? /^xtimator-reply:([0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12})$/.exec(entry.biz_opaque_callback_data)
      : null
    if (marker) {
      const phone = typeof entry.recipient_id === 'string' && /^[1-9]\d{6,14}$/.test(entry.recipient_id)
        ? `+${entry.recipient_id}`
        : undefined
      const { reconcileWhatsAppReply } = await import('@/lib/whatsapp/reply-billing')
      await reconcileWhatsAppReply(entry.id, marker[1], phone)
    }
  } catch (error) {
    if (options.strict) throw error
    console.warn('[messaging-cost] WhatsApp status could not be recorded')
  }
}

/** Apply each receipt independently. Strict callers retry the durable delivery
 * if any write failed. Replaying already applied recipients is safe. */
export async function applyWhatsAppStatuses(entries: WhatsAppStatusEntry[], options: { strict?: boolean } = {}): Promise<void> {
  let failed = false
  for (const entry of entries) {
    try {
      await applyWhatsAppStatus(entry, options)
    } catch {
      failed = true
    }
  }
  if (failed) throw new Error('Some WhatsApp statuses could not be recorded')
}

export type PendingWhatsAppReceipt = {
  reference: string
  received_at: string
  reason: 'missing_send' | 'awaiting_pricing'
}

export async function getPendingWhatsAppReceipts(limit = 10): Promise<PendingWhatsAppReceipt[]> {
  const { data, error } = await requireServiceClient().rpc('whatsapp_pending_provider_receipts', { p_limit: limit })
  if (error) throw new Error('WhatsApp receipt reconciliation is unavailable')
  return data ?? []
}

/** Retain redacted receipt evidence for the same seven days as accepted payloads. */
export async function maintainWhatsAppProviderReceipts(): Promise<void> {
  const svc = requireServiceClient()
  const { error } = await svc.rpc('whatsapp_expire_provider_receipts')
  if (error) throw new Error('WhatsApp receipt retention failed')
  const pending = await getPendingWhatsAppReceipts(100)
  if (pending.length === 0) return
  const { notifyOps } = await import('@/lib/observability/ops-alert')
  await notifyOps({
    kind: 'pipeline_stuck',
    severity: 'warning',
    title: 'WhatsApp receipts need reconciliation',
    message: `At least ${pending.length} status receipts need a send record or pricing. See Admin → Inbox → Settings.`,
    dedupeKey: 'whatsapp-provider-receipt-reconciliation',
    suppressWindowSec: 3600,
  })
}
