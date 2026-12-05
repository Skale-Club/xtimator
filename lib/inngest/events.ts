/**
 * Phase 67: Inngest event name constants + payload type aliases.
 *
 * Implements INNGEST-01 (event name registry).
 *
 * Event-name constants give type-safety at dispatch sites. Payload shapes
 * are documented inline; consumers cast `event.data` to the typed payload.
 */

export const EVENT_ESTIMATE_GENERATE = 'estimate/generate.requested' as const
export const EVENT_TRANSCRIBE_AUDIO = 'audio/transcribe.requested' as const
export const EVENT_ANALYZE_PHOTOS = 'photos/analyze.requested' as const
export const EVENT_WHATSAPP_PROCESS = 'whatsapp/process.requested' as const
/**
 * Quick task 260603-lrf — dispatched by handler.ts for session-state inbound
 * (awaiting_confirm). Carries a SINGLE message + session snapshot; the
 * whatsAppIntentRouterJob runs the intent-router graph off the webhook ack path.
 */
export const EVENT_WHATSAPP_INTENT = 'whatsapp/intent.requested' as const
/**
 * Credits plan 2026-11-20: a company received credits (a top-up, the monthly
 * grant, a subscription start, an admin adjustment). Runs paused for credits
 * (lib/inngest/credit-pause.ts) wait for it and carry on.
 */
export const EVENT_CREDITS_GRANTED = 'billing/credits.granted' as const
export type CreditsGrantedPayload = { companyId: string; credits: number; source: string }

export type EstimateGeneratePayload = {
  /**
   * 260928: the user who started this capture. The generate function sends
   * them the "estimate ready" push notification (lib/notifications/estimate-push.ts).
   * Deliberately separate from `createdByUserId`, which drives "Prepared by" in
   * PDFs and is not set by the web capture paths. Optional so older callers compile.
   */
  notifyUserId?: string

  companyId: string
  projectId: string
  requestId: string
  /** Optional language override — forwarded from the UI language selector. */
  language?: 'en' | 'pt' | 'es'
  /**
   * Free-form prompts from non-recording sources (MCP `create_estimate` tool,
   * WhatsApp text messages, future "describe in your own words" UI). Forwarded
   * to `generateEstimateForProject` so projects without transcripts/photos can
   * still produce an estimate.
   */
  prompts?: string[]
  /**
   * Phase 91 (REC-03): attempt lineage carried in-flight only; Phase 92 owns
   * durable persistence. Minted once per capture session and reused on Retry so
   * the lineage survives a re-dispatch. Optional so older callers still compile.
   */
  attemptId?: string
  /**
   * Phase 92 (EVENT-03): input type derived at the entrypoint (D-07) so every
   * downstream pipeline_events row can record which path produced the estimate.
   * Optional so older callers still compile; routes default to `manual_text`.
   */
  inputType?: 'recording' | 'photo' | 'manual_text'
  /**
   * Phase 97 (OBS-01): channel discriminator for Langfuse trace tagging.
   * 'mcp' when the estimate is triggered from the MCP create_estimate tool;
   * 'web' (or absent) for the web UI path. WhatsApp uses a separate Inngest
   * function and does not flow through this payload.
   * Optional so all existing callers remain valid without changes.
   */
  channel?: 'web' | 'mcp'
  /** auth.users.id of the staff member or owner who triggered generation. Drives "Prepared by" in PDFs. */
  createdByUserId?: string
}

export type TranscribeAudioPayload = {
  /**
   * 260928: the user who started this capture. The generate function sends
   * them the "estimate ready" push notification (lib/notifications/estimate-push.ts).
   * Deliberately separate from `createdByUserId`, which drives "Prepared by" in
   * PDFs and is not set by the web capture paths. Optional so older callers compile.
   */
  notifyUserId?: string

  companyId: string
  recordingId: string
  storagePath: string
  /**
   * Phase 91 (REC-03): attempt lineage carried in-flight only; Phase 92 owns
   * durable persistence. Optional so older callers still compile.
   */
  attemptId?: string
  /**
   * Phase 92 (EVENT-03): input type derived at the entrypoint (D-07). The
   * transcribe path is always `recording`. Optional so older callers compile.
   */
  inputType?: 'recording' | 'photo' | 'manual_text'
  /**
   * When true, the transcription job automatically dispatches EVENT_ESTIMATE_GENERATE
   * after saving the transcript, enabling fire-and-forget from the client.
   */
  autoGenerateEstimate?: boolean
  /** Forwarded to the generate-estimate event for idempotency. */
  requestId?: string
  /** Estimate language forwarded to the generate-estimate event. */
  estimateLanguage?: 'en' | 'pt' | 'es'
  /**
   * 260707-lyq (P4): retry ordinal. transcribeRecording folds this into the
   * dispatched event id (`transcribe-${recordingId}-r${dispatchNonce}`) so a
   * genuine user Retry mints a NEW Inngest event id instead of colliding with
   * the original dispatch's id — the function-level `idempotency` config was
   * also removed (see transcribe-audio.ts) so the new run actually executes
   * instead of being absorbed by Inngest's 24h event-id dedup window.
   */
  dispatchNonce?: number
}

export type AnalyzePhotosPayload = {
  /**
   * 260928: the user who started this capture. The generate function sends
   * them the "estimate ready" push notification (lib/notifications/estimate-push.ts).
   * Deliberately separate from `createdByUserId`, which drives "Prepared by" in
   * PDFs and is not set by the web capture paths. Optional so older callers compile.
   */
  notifyUserId?: string

  companyId: string
  projectId: string
  requestId: string
  /**
   * Phase 92 (EVENT-03 / RESEARCH Pitfall 2): attempt lineage — this payload had
   * NO attemptId before Phase 92. Minted client-side (crypto.randomUUID, reused
   * on Retry) or a server fallback (D-08). Optional so older callers compile.
   */
  attemptId?: string
  /**
   * Phase 92 (EVENT-03): input type derived at the entrypoint (D-07). The
   * analyze-photos path is always `photo`. Optional so older callers compile.
   */
  inputType?: 'recording' | 'photo' | 'manual_text'
  /**
   * 260707-hhp (P1): when true, the analyze-photos job automatically dispatches
   * EVENT_ESTIMATE_GENERATE after descriptions are written, mirroring
   * TranscribeAudioPayload's identical chain field for fire-and-forget dispatch.
   */
  autoGenerateEstimate?: boolean
  /** Estimate language forwarded to the generate-estimate event. */
  estimateLanguage?: 'en' | 'pt' | 'es'
}

export type WhatsAppProcessPayload = {
  senderUserId?: string | null
  companyId: string
  projectId: string
  ownerPhone: string
  messages: unknown[] // WhatsAppMessage[] in the handler — left as unknown[] here to avoid a circular import
  normalizedMedia?: { messageId: string; kind: 'photo' | 'audio'; text: string }
  batchKey: string
}

/**
 * Quick task 260603-lrf — payload for EVENT_WHATSAPP_INTENT.
 *
 * Carries a single inbound message + the active session snapshot. The router
 * normalizes the message (audio/photo→text), classifies the intent, and routes
 * to the existing confirm/edit/create/query flows.
 *
 * ownerPhone is E.164 WITH '+'; fromPhone is E.164 WITHOUT '+' (the shape
 * processInboundMessages expects for the CREATE path).
 */
export type WhatsAppIntentPayload = {
  senderUserId?: string | null
  /** Pending customer-message draft at route capture. Null records its absence. */
  pendingSendId?: string | null
  companyId: string
  ownerPhone: string
  fromPhone: string
  message: unknown // WhatsAppMessage — unknown[] to avoid circular import
  messages?: unknown[]
  session: {
    id: string
    state: string
    draft_project_id: string | null
    draft_estimate_id: string | null
    review_generation?: string | null
  } | null
  batchKey: string
}

/**
 * Phase 77 (NOTIF-03 / NOTIF-09) — Notification email queue event.
 *
 * Emitted by `lib/notifications/dispatch.ts` when an event resolves to the
 * email channel. Handled by the digest worker (77-06), which groups
 * notifications by user + category and sends a branded Resend email.
 */
export const EVENT_NOTIFICATION_EMAIL_QUEUED =
  'notification/email.queued' as const

export type NotificationEmailQueuedPayload = {
  notificationId: string
  userId: string
  companyId: string
  eventType: string
  category: string
  title: string
  body: string
  linkUrl?: string
}

export type NotificationEmailQueuedEvent = {
  name: typeof EVENT_NOTIFICATION_EMAIL_QUEUED
  data: NotificationEmailQueuedPayload
}

/**
 * Phase 104 (NOTIF-03 / NOTIF-04 / NOTIF-07) — async WhatsApp/SMS owner-notification
 * send. Emitted by `lib/notifications/dispatch.ts`'s whatsapp/sms branches (gated by
 * channel-enabled + phone-on-file + per-channel opt-in) and handled by
 * `notificationChannelSend`, which calls `sendWhatsAppTemplate` / `sendSms`
 * off the request path. Best-effort — a failing send is logged, never blocks the
 * in-app insert or the other channel.
 */
export const EVENT_NOTIFICATION_WHATSAPP_SEND =
  'notification/whatsapp.send' as const
export const EVENT_NOTIFICATION_SMS_SEND = 'notification/sms.send' as const

export type NotificationChannelSendPayload =
  | {
      channel: 'whatsapp'
      to: string
      userId: string
      companyId: string
      eventType: string
      templateName: string
      languageCode: string
      variables: string[]
      /** Source copy, used for a free-form send inside the 24h window and for the owner_update fallback. */
      title?: string
      body?: string
      ownerLanguage?: 'en' | 'pt' | 'es'
      creditNotice?: 'low' | 'exhausted'
    }
  | {
      channel: 'sms'
      to: string
      userId: string
      companyId: string
      eventType: string
      body: string
    }

export type NotificationChannelSendEvent = {
  name:
    | typeof EVENT_NOTIFICATION_WHATSAPP_SEND
    | typeof EVENT_NOTIFICATION_SMS_SEND
  data: NotificationChannelSendPayload
}

/**
 * Phase 1000 (XPHERE-B4) — Xphere CRM sync request.
 *
 * Every lifecycle hook (Plan 04) and the backfill route (Plan 05) drive a sync
 * by `inngest.send({ name: EVENT_XPHERE_SYNC, data: { companyId, event } })`.
 * The xphereSyncJob loads the company fresh, builds the payload, and POSTs it.
 */
export const EVENT_XPHERE_SYNC = 'xphere/sync.requested' as const

export type XphereSyncRequestedPayload = {
  companyId: string
  event: import('@/lib/integrations/xphere/types').XphereSyncEvent
  /** ISO8601; the job falls back to "now" if absent. */
  occurredAt?: string
}

/**
 * Ads tracking (2026-11-21) — report one server-side conversion (sign_up,
 * first_estimate, purchase) to GA4 and Meta. Dormant until enabled in
 * /admin/integrations → Ads & Analytics; the job records every request in
 * marketing_conversions (unique event_id) whether or not it sends.
 */
export const EVENT_MARKETING_CONVERSION = 'marketing/conversion.requested' as const

export type MarketingConversionPayload = {
  companyId: string
  name: 'sign_up' | 'first_estimate' | 'purchase'
  /** Unique per conversion: dedupes retries, redeliveries and both platforms. */
  eventId: string
  /** ISO8601 time the conversion happened. */
  occurredAt: string
  value?: number | null
  currency?: string | null
}

/**
 * Phase 193-01 — first-view owner-notification email, moved OFF the public
 * share-page request path. app/estimate/[token]/actions.ts's logEstimateView
 * still does the first-view `viewed_at` write, the `estimate_activity` row,
 * and the in-app notify() call inline (all cheap, same-request writes) — only
 * the Resend send (an external HTTP call) is deferred to this event, handled
 * by lib/inngest/functions/estimate-viewed-notification.ts. Deliberately
 * carries no PII: the job re-reads company/project fresh by id, the same
 * "re-derive, don't trust the event payload" discipline as
 * notification-email-digest.ts.
 */
export const EVENT_ESTIMATE_VIEWED_NOTIFICATION = 'estimate/viewed.notification' as const

export type EstimateViewedNotificationPayload = {
  companyId: string
  projectId: string
}
