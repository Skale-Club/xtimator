import 'server-only'
import { requireServiceClient } from '@/lib/supabase/service'
import { findMetaTemplateByName, getMetaTemplateStatus, mapMetaEventToStatus } from '@/lib/whatsapp/meta-templates-client'
import { getWhatsAppPlatformConfig } from '@/lib/platform-config'

export interface TemplateStatusUpdateInput {
  message_template_id?: string
  template_name?: string
  language?: string
  event: string
  reason?: string
  eventTime?: number
}

/** Internal callback: only the verified, durably accepted webhook worker calls this. */
export async function applyTemplateStatusUpdate(input: TemplateStatusUpdateInput): Promise<void> {
  if (!input.message_template_id && !input.template_name) throw new Error('Missing template identifier')
  const svc = requireServiceClient()
  if (!input.event) throw new Error('Missing template status')
  const select = () => svc.from('whatsapp_notification_templates').select('id')
  let found = input.message_template_id
    ? await select().eq('meta_template_id', input.message_template_id)
    : { data: [], error: null }
  if (found.error) throw new Error('Template lookup failed')
  if (!found.data?.length && input.template_name && input.language) {
    found = await select().eq('template_name', input.template_name).eq('language_code', input.language)
      .is('meta_template_id', null)
    if (found.error) throw new Error('Template name lookup failed')
  }
  // Another application on the WABA can own a template not tracked here.
  if (!found.data?.length) return
  const now = Date.now()
  const timestamp = typeof input.eventTime === 'number' && Number.isSafeInteger(input.eventTime) && input.eventTime > 0 &&
    input.eventTime * 1000 <= now + 60_000 ? input.eventTime * 1000 : null
  let providerStatus = input.event
  let reason = input.reason ?? null
  let metaId = input.message_template_id
  // An unordered notification without a trustworthy timestamp cannot replace
  // the registry's known status. Read the current status from Meta instead.
  if (timestamp === null) {
    const config = await getWhatsAppPlatformConfig()
    if (!config.accessToken || !config.wabaId) throw new Error('Cannot reconcile template status without Meta credentials')
    if (metaId) {
      const current = await getMetaTemplateStatus(metaId, config.accessToken)
      if (!current.ok || !current.result.status) throw new Error('Could not reconcile Meta template status')
      providerStatus = current.result.status
      reason = current.result.rejectionReason
    } else if (input.template_name && input.language) {
      const current = await findMetaTemplateByName(config.wabaId, config.accessToken, input.template_name, input.language)
      if (!current.ok) throw new Error('Could not reconcile Meta template variant')
      providerStatus = current.result.status
      reason = current.result.rejectionReason
      metaId = current.result.id
    } else {
      return
    }
  }
  const status = mapMetaEventToStatus(providerStatus)
  const statusAt = new Date(timestamp ?? now).toISOString()
  const operator = status === 'approved' ? 'lt' : 'lte'
  let update = svc.from('whatsapp_notification_templates').update({
    status,
    updated_at: new Date(now).toISOString(),
    meta_status_at: statusAt,
    rejection_reason: status === 'rejected' ? reason : null,
    ...(metaId ? { meta_template_id: metaId } : {}),
  }).in('id', found.data.map(row => row.id)).or(`meta_status_at.is.null,meta_status_at.${operator}.${statusAt}`)
  if (status === 'approved') update = update.neq('status', 'incompatible')
  const { error } = await update
  if (error) throw new Error('Template status update failed')
}
