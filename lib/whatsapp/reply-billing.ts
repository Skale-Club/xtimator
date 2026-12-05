import 'server-only'

import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { getWhatsAppPlan } from '@/lib/billing/plan-features'
import { requireServiceClient } from '@/lib/supabase/service'

type ReplyScope = {
  companyId: string
  phone: string
  key: string
  credits: number
  signupOnly: boolean
}
export type ReplyAdmission =
  | { state: 'accepted'; scope: ReplyScope }
  | { state: 'plan' | 'credits' | 'expired' }

const replyScope = new AsyncLocalStorage<ReplyScope & { next: number }>()

function reservationId(scope: Pick<ReplyScope, 'companyId' | 'key'>, position: number) {
  const hex = createHash('sha256').update(`whatsapp-reply:${scope.companyId}:${scope.key}:${position}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function reserve(scope: ReplyScope, id: string, minimum = 0) {
  const { data, error } = await requireServiceClient().rpc('reserve_whatsapp_reply_credits', {
    p_id: id, p_company_id: scope.companyId, p_recipient: scope.phone,
    p_credits: scope.credits, p_minimum: minimum, p_signup_only: scope.signupOnly,
  })
  if (error) throw new Error('WhatsApp reply credits could not be reserved', { cause: error })
  return data
}

export async function admitWhatsAppReply(input: Pick<ReplyScope, 'companyId' | 'phone' | 'key'>, minimum = 0): Promise<ReplyAdmission> {
  const id = reservationId(input, 0)
  const { data: previous, error } = await requireServiceClient().from('whatsapp_reply_credit_holds')
    .select('credits, signup_only, state, expires_at')
    .eq('id', id).eq('company_id', input.companyId).maybeSingle()
  if (error) throw new Error('WhatsApp reply admission could not be checked', { cause: error })
  if (previous && !['failed', 'expired'].includes(previous.state) && Date.parse(previous.expires_at) > Date.now()) {
    return { state: 'accepted', scope: { ...input, credits: previous.credits, signupOnly: previous.signup_only } }
  }
  if (previous) return { state: 'expired' }

  const plan = await getWhatsAppPlan(input.companyId)
  if (!plan.allowed) return { state: 'plan' }
  const scope = { ...input, credits: plan.metered ? plan.messageCredits : 0, signupOnly: plan.signupOnly }
  if (!plan.metered) {
    if (minimum > 0 && !plan.byok) {
      const { checkCredits } = await import('@/lib/billing/credit-ledger')
      const credit = await checkCredits(requireServiceClient(), input.companyId, minimum, { failClosed: true })
      if (credit.unavailable) throw new Error('WhatsApp credit balance could not be checked')
      if (!credit.allowed) return { state: 'credits' }
    }
    return { state: 'accepted', scope }
  }
  const result = await reserve(scope, id, plan.byok ? 0 : minimum)
  if (result === 'credits' || result === 'expired') return { state: result }
  return { state: 'accepted', scope }
}

export function withWhatsAppReplyScope<T>(scope: ReplyScope | null, run: () => Promise<T>): Promise<T> {
  return scope ? replyScope.run({ ...scope, next: 0 }, run) : run()
}

export function hasWhatsAppReplyAdmission(companyId: string, phone: string) {
  const scope = replyScope.getStore()
  return scope?.companyId === companyId && scope.phone === phone
}

export function isAdmittedWhatsAppTrial(companyId: string) {
  const scope = replyScope.getStore()
  return scope?.companyId === companyId && scope.signupOnly
}

export async function releaseUnusedWhatsAppReply(scope: ReplyScope | null) {
  if (!scope?.credits) return
  const { error } = await requireServiceClient().from('whatsapp_reply_credit_holds').update({ state: 'expired' })
    .eq('id', reservationId(scope, 0)).eq('state', 'held')
  if (error) throw new Error('Unused WhatsApp reply hold could not be released', { cause: error })
}

export async function beginWhatsAppReplySend(companyId: string, phone: string): Promise<
  { state: 'legacy' } | { state: 'blocked'; wamid: string | null } | { state: 'send'; id: string }
> {
  const current = replyScope.getStore()
  let scope: ReplyScope
  let position = 0
  if (current && current.companyId === companyId && current.phone === phone) {
    if (!current.credits) return { state: 'legacy' }
    position = current.next++
    scope = current
  } else {
    const plan = await getWhatsAppPlan(companyId)
    if (!plan.allowed) return { state: 'blocked', wamid: null }
    if (!plan.metered) return { state: 'legacy' }
    scope = { companyId, phone, key: randomUUID(), credits: plan.messageCredits, signupOnly: plan.signupOnly }
  }
  const id = reservationId(scope, position)
  const result = await reserve(scope, id)
  if (result === 'credits' || result === 'expired') return { state: 'blocked', wamid: null }
  const { data, error } = await requireServiceClient().rpc('begin_whatsapp_reply_send', { p_id: id })
  if (error) throw new Error('WhatsApp reply send could not be reserved', { cause: error })
  return data?.[0]?.send_now ? { state: 'send', id } : { state: 'blocked', wamid: data?.[0]?.provider_message_id ?? null }
}

export async function rejectWhatsAppReplySend(id: string) {
  const { error } = await requireServiceClient().from('whatsapp_reply_credit_holds').update({ state: 'rejected' })
    .eq('id', id).eq('state', 'sending')
  if (error) throw new Error('Failed WhatsApp reply hold could not be released', { cause: error })
}

export async function reconcileWhatsAppReply(wamid: string, holdId?: string, phone?: string) {
  const { error } = await requireServiceClient().rpc('finish_whatsapp_reply_credit', {
    p_wamid: wamid, p_hold_id: holdId ?? null, p_recipient: phone ?? null,
  })
  if (error) throw new Error('WhatsApp reply credits could not be reconciled', { cause: error })
}

export async function maintainWhatsAppReplyCredits() {
  const svc = requireServiceClient()
  const { error: expiryError } = await svc.rpc('expire_whatsapp_reply_credits')
  if (expiryError) throw new Error('WhatsApp reply hold expiry failed', { cause: expiryError })
  const { data, error } = await svc.from('whatsapp_reply_credit_holds')
    .select('id, company_id, previous_balance, balance_after')
    .eq('state', 'delivered').is('notified_at', null).order('created_at').limit(100)
  if (error) throw new Error('WhatsApp credit notice queue is unavailable', { cause: error })
  if (!data?.length) return
  const [{ getBillingConfig }, { notifyLowCreditBalance }, { triggerAutoTopupIfNeeded }] = await Promise.all([
    import('@/lib/billing/billing-config'), import('@/lib/billing/credit-ledger'), import('@/lib/billing/auto-topup'),
  ])
  const cfg = await getBillingConfig()
  for (const row of data) {
    const { data: company, error: balanceError } = await svc.from('companies').select('credit_balance')
      .eq('id', row.company_id).maybeSingle()
    if (balanceError) throw new Error('Current credit balance is unavailable', { cause: balanceError })
    if (company && company.credit_balance <= row.balance_after) {
      await notifyLowCreditBalance({
        companyId: row.company_id, previousBalance: row.previous_balance,
        newBalance: row.balance_after, thresholds: cfg.lowBalanceThresholds, retryWhatsApp: true,
      })
      await triggerAutoTopupIfNeeded({ companyId: row.company_id, newBalance: company.credit_balance })
    }
    const { error: marked } = await svc.from('whatsapp_reply_credit_holds')
      .update({ notified_at: new Date().toISOString() }).eq('id', row.id).is('notified_at', null)
    if (marked) throw new Error('WhatsApp credit notice could not be checkpointed', { cause: marked })
  }
}
