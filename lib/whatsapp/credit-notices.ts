import 'server-only'

import { getPlanFeatures } from '@/lib/billing/plan-features'
import { inngest } from '@/lib/inngest/client'
import { EVENT_NOTIFICATION_WHATSAPP_SEND } from '@/lib/inngest/events'
import { resolveOwnerPhone } from '@/lib/notifications/owner-phone'
import { readUserPreferences } from '@/lib/notifications/preferences'
import {
  CREDIT_BALANCE_TEMPLATE_NAMES, isApprovedNotificationTemplate, templateLanguageCode, type OwnerTemplateLanguage,
} from '@/lib/notifications/whatsapp-registry'
import { getWhatsAppPlatformConfig } from '@/lib/platform-config'
import { requireServiceClient } from '@/lib/supabase/service'
import { getMetaTemplateStatus } from '@/lib/whatsapp/meta-templates-client'
import { isWhatsAppRolloutRecipientAllowed } from '@/lib/whatsapp/outbound-guard'
import { resolveOwnerLanguage } from '@/lib/whatsapp/owner-language'

export type WhatsAppCreditNotice = 'low' | 'exhausted'

const EVENTS = {
  low: { type: 'quota.80pct', template: CREDIT_BALANCE_TEMPLATE_NAMES.low },
  exhausted: { type: 'quota.exhausted', template: CREDIT_BALANCE_TEMPLATE_NAMES.exhausted },
} as const

export async function hasWhatsAppCreditNoticeConsent(userId: string) {
  const prefs = await readUserPreferences(userId)
  return Boolean(prefs?.whatsapp_opt_in_at && prefs.categories?.billing?.whatsapp !== false)
}

export async function getApprovedWhatsAppCreditTemplate(
  kind: WhatsAppCreditNotice, language: OwnerTemplateLanguage, variables: string[],
) {
  const spec = EVENTS[kind]
  const wanted = templateLanguageCode(language)
  const { data, error } = await requireServiceClient().from('whatsapp_notification_templates')
    .select('template_name, language_code, meta_template_id, status, variables_schema, quick_reply_count')
    .eq('event_type', spec.type).eq('template_name', spec.template).eq('status', 'approved')
    .in('language_code', [...new Set([wanted, 'en_US'])])
  if (error) throw new Error('Credit notice template status is unavailable', { cause: error })
  const variants = (data ?? []).filter(isApprovedNotificationTemplate)
  const config = await getWhatsAppPlatformConfig()
  if (!config.accessToken || variables.length !== 2) return null
  for (const code of new Set([wanted, 'en_US'])) {
    const row = variants.find((variant) => variant.language_code === code)
    if (!row?.meta_template_id || !/^\d+$/.test(row.meta_template_id)) continue
    const current = await getMetaTemplateStatus(row.meta_template_id, config.accessToken, { includeCategory: true })
    if (current.ok && current.result.status.toUpperCase() === 'APPROVED' && current.result.category === 'UTILITY') {
      return { name: spec.template, languageCode: code, bodyVariables: variables }
    }
  }
  return null
}

const EMPTY_BALANCE = {
  en: 'Your Xtimator credits ran out. The WhatsApp assistant will be available again when your account has enough credits.',
  pt: 'Seus créditos do Xtimator acabaram. O assistente do WhatsApp volta a funcionar quando sua conta tiver créditos suficientes.',
  es: 'Se agotaron tus créditos de Xtimator. El asistente de WhatsApp volverá a estar disponible cuando tu cuenta tenga créditos suficientes.',
}

export async function queueWhatsAppCreditNotice(companyId: string, kind: WhatsAppCreditNotice, balance: number, window: string) {
  if (!(await getPlanFeatures()).whatsappCreditMetering) return
  const svc = requireServiceClient()
  const { data, error } = await svc.from('company_members').select('user_id')
    .eq('company_id', companyId).eq('role', 'owner')
    .order('created_at').order('user_id').limit(1).maybeSingle()
  if (error) throw new Error('Credit notice owner is unavailable', { cause: error })
  if (!data?.user_id || !await hasWhatsAppCreditNoticeConsent(data.user_id)) return
  const to = await resolveOwnerPhone(companyId, data.user_id)
  if (!to || !isWhatsAppRolloutRecipientAllowed(to, companyId)) return

  const { data: company, error: companyError } = await svc.from('companies').select('name').eq('id', companyId).single()
  if (companyError || !company) throw new Error('Credit notice account is unavailable', { cause: companyError })
  const language = await resolveOwnerLanguage(svc, companyId)
  const remaining = Math.max(0, balance)
  const low = {
    en: `Your Xtimator credit balance is low. You have ${remaining} credits remaining.`,
    pt: `Seu saldo de créditos do Xtimator está baixo. Restam ${remaining} créditos.`,
    es: `Tu saldo de créditos de Xtimator es bajo. Te quedan ${remaining} créditos.`,
  }
  await inngest.send({
    id: `wa-credit-${kind}-${companyId}-${window}`,
    name: EVENT_NOTIFICATION_WHATSAPP_SEND,
    data: {
      channel: 'whatsapp', companyId, userId: data.user_id, to, eventType: EVENTS[kind].type,
      templateName: EVENTS[kind].template, languageCode: templateLanguageCode(language), ownerLanguage: language,
      variables: [company.name, String(remaining)], body: kind === 'low' ? low[language] : EMPTY_BALANCE[language],
      creditNotice: kind,
    },
  })
}
