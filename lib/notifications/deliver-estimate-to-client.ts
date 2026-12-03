import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { assertSendAllowed, type SendChannel } from '@/lib/notifications/customer-send-gate'
import { sendCustomerMessage } from '@/lib/notifications/customer-send'
import { shareLinkExpiryFromNow } from '@/lib/estimates/share-link'
import { runClaimedCommandRpc, type CommandClaim } from '@/lib/whatsapp/session-commands'
import type { EstimateLanguage } from '@/lib/i18n/resolve-estimate-language'

/**
 * Deliver an estimate to the END CLIENT through the platform: email and/or SMS
 * only. The client never receives WhatsApp from the bot's number.
 *
 * Channel rules (the single place they live):
 *   - client has an email -> email
 *   - client has a phone  -> SMS (when the company has SMS delivery enabled)
 *   - both                -> both
 *   - neither             -> nothing is sent ('no_contact'); the caller tells the owner
 *
 * Every send goes through the gated, audited, cost-recorded funnel
 * (assertSendAllowed -> sendCustomerMessage, purpose 'customer_message'), in the
 * business's name: SMS opens with the business name, email is sent from
 * "{business} via Xtimator". Used by the WhatsApp bot's send_estimate tool; the
 * editor's Send routes keep their own explicit single-channel flows.
 *
 * Pass a SERVICE client (estimate_deliveries / estimate_activity writes).
 */

export interface ClientContacts {
  clientId: string
  clientName: string | null
  email: string | null
  phone: string | null
}

export interface ChannelOutcome {
  channel: SendChannel
  ok: boolean
  /** Machine reason when not ok: gate reason, 'sms_disabled', or the send error. */
  reason?: string
}

export type DeliverEstimateOutcome =
  | { status: 'sent'; sent: SendChannel[]; failed: ChannelOutcome[] }
  | { status: 'no_contact' }
  | { status: 'not_delivered'; failed: ChannelOutcome[] }

export async function getClientContacts(
  svc: SupabaseClient,
  companyId: string,
  clientId: string | null,
): Promise<ClientContacts | null> {
  if (!clientId) return null
  const { data, error } = await svc
    .from('clients')
    .select('name, email, phone')
    .eq('id', clientId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (error) throw new Error('Could not read the client contact', { cause: error })
  if (!data) return null
  const email = ((data.email as string | null) ?? '').trim()
  const phone = ((data.phone as string | null) ?? '').trim()
  return {
    clientId,
    clientName: (data.name as string | null) ?? null,
    email: email || null,
    phone: phone || null,
  }
}

export async function deliverEstimateToClient(params: {
  svc: SupabaseClient
  companyId: string
  estimateId: string
  projectId: string
  businessName: string
  shareUrl: string
  contacts: ClientContacts
  command?: CommandClaim
}): Promise<DeliverEstimateOutcome> {
  const { svc, companyId, estimateId, projectId, businessName, shareUrl, contacts, command } = params

  const wanted: SendChannel[] = []
  if (contacts.email) wanted.push('email')
  if (contacts.phone) wanted.push('sms')
  if (wanted.length === 0) return { status: 'no_contact' }

  let smsEnabled = true
  if (contacts.phone) {
    const { data: company } = await svc
      .from('companies')
      .select('sms_delivery_enabled')
      .eq('id', companyId)
      .maybeSingle()
    smsEnabled = Boolean((company as { sms_delivery_enabled?: boolean | null } | null)?.sms_delivery_enabled)
  }

  const sent: SendChannel[] = []
  const failed: ChannelOutcome[] = []
  const channelHistory = new Map<string, { status: string; client_id: string | null; destination: string | null }>()
  if (command) {
    const { data, error } = await svc.from('whatsapp_estimate_delivery_channels')
      .select('channel, status, client_id, destination').eq('company_id', companyId).eq('estimate_id', estimateId)
    if (error) throw new Error('Could not read the estimate delivery history', { cause: error })
    for (const row of data ?? []) channelHistory.set(row.channel, row)
  }

  for (const channel of wanted) {
    const previous = channelHistory.get(channel)
    const destination = channel === 'email' ? contacts.email! : contacts.phone!
    if (previous && previous.status !== 'retryable') {
      if (previous.status === 'sent' && previous.client_id === contacts.clientId && previous.destination === destination) sent.push(channel)
      else failed.push({ channel, ok: false, reason: 'delivery_unverified' })
      continue
    }

    if (channel === 'sms' && !smsEnabled) {
      failed.push({ channel, ok: false, reason: 'sms_disabled' })
      continue
    }

    const gate = await assertSendAllowed(companyId, contacts.clientId, channel)
    if (!gate.allowed || !gate.permit) {
      failed.push({ channel, ok: false, reason: gate.reason ?? 'gate_denied' })
      continue
    }

    if (command) {
      const reservation = await runClaimedCommandRpc(svc, 'whatsapp_claim_estimate_delivery_channel', command, {
        p_client_id: contacts.clientId,
        p_channel: channel,
      })
      if (reservation !== 'claimed') {
        if (reservation === 'sent') sent.push(channel)
        else if (reservation === 'dispatching' || reservation === 'unverified') {
          failed.push({ channel, ok: false, reason: 'delivery_unverified' })
        } else throw new Error('Could not reserve the estimate delivery channel')
        continue
      }
    }

    const result = await sendCustomerMessage({
      permit: gate.permit,
      companyId,
      clientId: contacts.clientId,
      businessName,
      triggerSource: 'agentic-whatsapp',
      ...(command ? { reviewedDestination: destination } : {}),
      template: {
        eventType: 'estimate.sent',
        vars: { businessName, shareUrl, clientName: contacts.clientName ?? undefined },
      },
    })

    if (command) {
      // A reservation is written before the network call and never replayed.
      // An interrupted or ambiguous provider response requires review in-app.
      await runClaimedCommandRpc(svc, 'whatsapp_record_estimate_delivery_channel', command, {
        p_channel: channel,
        p_client_id: contacts.clientId,
        p_recipient_email: channel === 'email' ? contacts.email : null,
        p_recipient_phone: channel === 'sms' ? contacts.phone : null,
        p_provider_message_id: result.providerMessageId ?? null,
        p_sent: result.ok,
        p_error: result.ok ? null : result.beforeDispatch ? `pre_dispatch:${result.error ?? 'unknown'}`
          : result.confirmedNotSent ? 'provider_rejected' : 'provider_outcome_unverified',
      })
      if (result.ok) sent.push(channel)
      else failed.push({ channel, ok: false, reason: result.beforeDispatch ? (result.error ?? 'pre_dispatch_failed')
        : result.confirmedNotSent ? 'provider_rejected' : 'delivery_unverified' })
      continue
    }

    const now = new Date().toISOString()
    await svc.from('estimate_deliveries').insert({
      estimate_id: estimateId,
      company_id: companyId,
      channel,
      format: 'online_link',
      recipient_email: channel === 'email' ? contacts.email : null,
      recipient_phone: channel === 'sms' ? contacts.phone : null,
      provider: channel === 'email' ? 'resend' : 'twilio',
      provider_message_id: result.providerMessageId ?? null,
      status: result.ok ? 'sent' : 'failed',
      error_message: result.ok ? null : (result.error ?? 'Send failed'),
      sent_at: result.ok ? now : null,
    })

    if (result.ok) {
      sent.push(channel)
      await svc.from('estimate_activity').insert({
        project_id: projectId,
        company_id: companyId,
        estimate_id: estimateId,
        event_type: 'estimate_sent',
        metadata: { channel, via: 'whatsapp-bot' },
      })
    } else {
      failed.push({ channel, ok: false, reason: result.error ?? 'send_failed' })
    }
  }

  if (command) {
    const retryDelivery = failed.some((row) => row.reason !== 'delivery_unverified')
    const { error } = await svc.from('whatsapp_estimate_commands').update({ retry_delivery: retryDelivery })
      .eq('id', command.commandId).eq('attempt_id', command.attemptId).eq('company_id', companyId)
    if (error) throw new Error('Could not finalize the delivery outcome', { cause: error })
  }
  if (sent.length === 0) return { status: 'not_delivered', failed }
  if (command) return { status: 'sent', sent, failed }

  // Same bookkeeping as the editor's Send: first send stamps sent_at, every send
  // refreshes the share-link expiry, the project moves to 'sent'.
  const now = new Date().toISOString()
  await svc.from('estimates').update({ sent_at: now }).eq('id', estimateId).is('sent_at', null)
  await svc.from('estimates').update({ share_expires_at: shareLinkExpiryFromNow() }).eq('id', estimateId)
  await svc.from('projects').update({ status: 'sent' }).eq('id', projectId)

  return { status: 'sent', sent, failed }
}

/** Human label for the owner confirmation: "email", "SMS" or "email and SMS". */
export function describeChannels(channels: SendChannel[], language: EstimateLanguage = 'en'): string {
  const labels = channels.map((c) => (c === 'email' ? 'email' : 'SMS'))
  return labels.join({ en: ' and ', pt: ' e ', es: ' y ' }[language])
}

/** One short reason per failed channel, for the owner. */
export function describeFailure(f: ChannelOutcome, language: EstimateLanguage = 'en'): string {
  const label = f.channel === 'email' ? 'email' : 'SMS'
  if (language === 'pt' || language === 'es') {
    const copy = language === 'pt' ? {
      suppressed: `o cliente desativou o recebimento por ${label}`,
      no_consent: 'o cliente ainda não autorizou o envio por SMS',
      quiet_hours: 'o horário permitido para SMS terminou, tente mais tarde',
      sms_disabled: 'o envio por SMS está desativado para esta empresa',
      delivery_unverified: `não consegui confirmar a entrega por ${label}. Confira o histórico antes de reenviar`,
      other: `não foi possível entregar por ${label}`,
    } : {
      suppressed: `el cliente desactivó los mensajes por ${label}`,
      no_consent: 'el cliente aún no autorizó los mensajes por SMS',
      quiet_hours: 'el SMS está fuera del horario permitido, vuelve a intentar más tarde',
      sms_disabled: 'el envío por SMS está desactivado para esta empresa',
      delivery_unverified: `no pude confirmar la entrega por ${label}. Revisa el historial antes de volver a enviarlo`,
      other: `no se pudo entregar por ${label}`,
    }
    if (f.reason === 'unresolvable_timezone') return copy.quiet_hours
    return f.reason && Object.hasOwn(copy, f.reason) ? copy[f.reason as keyof typeof copy] : copy.other
  }
  switch (f.reason) {
    case 'suppressed':
      return `the client opted out of ${label}`
    case 'no_consent':
      return 'the client has not agreed to SMS yet'
    case 'quiet_hours':
    case 'unresolvable_timezone':
      return 'SMS is outside the client\'s allowed hours, try again later'
    case 'sms_disabled':
      return 'SMS delivery is off for this company'
    case 'delivery_unverified':
      return `${label} delivery could not be verified. Check the estimate's delivery history before sending it again`
    default:
      return `the ${label} could not be delivered`
  }
}
