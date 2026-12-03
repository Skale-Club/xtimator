'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/auth/admin-context'
import { requireServiceClient } from '@/lib/supabase/service'
import { getWhatsAppRollout, isWhatsAppRolloutRecipientAllowed } from '@/lib/whatsapp/outbound-guard'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export async function replayFailedWhatsAppIngress(kind: string, id: string, failedAt: string) {
  const admin = await requireAdmin()
  if (typeof id !== 'string' || !(kind === 'webhook' && /^[a-f0-9]{64}$/.test(id) || kind === 'batch' && UUID.test(id)) ||
    typeof failedAt !== 'string' || failedAt.length > 40 || !Number.isFinite(Date.parse(failedAt))) return 'unavailable'
  if (getWhatsAppRollout() === 'off') return 'blocked'

  const svc = requireServiceClient()
  if (kind === 'batch') {
    const { data, error } = await svc.from('whatsapp_ingress_batches').select('company_id, owner_phone').eq('id', id).maybeSingle()
    if (error) return 'error'
    if (!data) return 'unavailable'
    if (!isWhatsAppRolloutRecipientAllowed(data.owner_phone, data.company_id)) return 'blocked'
  }
  const { data, error } = await svc.rpc('replay_failed_whatsapp_ingress', {
    p_kind: kind, p_id: id, p_failed_at: failedAt, p_actor_id: admin.userId, p_actor_email: admin.email,
  })
  if (error) return 'error'
  if (data === 'queued' || data === 'already_queued') {
    revalidatePath('/admin/inbox/settings')
    return 'queued'
  }
  if (data === 'busy' || data === 'dedup_expired') return data as 'busy' | 'dedup_expired'
  return 'unavailable'
}
