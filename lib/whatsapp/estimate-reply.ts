import 'server-only'
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isExplicitWhatsAppSendRejection, sendWhatsAppMessage } from '@/lib/whatsapp/client'

/** Reserve before calling Meta. A worker interrupted after dispatch leaves a reviewable row. */
export async function sendEstimateReply(
  svc: SupabaseClient,
  input: { attemptId: string; companyId: string; projectId: string; ownerPhone: string; body: string; revisionEvidence?: string; billable?: boolean }
): Promise<string | null> {
  const { attemptId, companyId, projectId, ownerPhone, body, billable = true } = input
  const bodyHash = createHash('sha256').update(JSON.stringify([body, input.revisionEvidence])).digest('hex')
  const { error: reserveError } = await svc.from('whatsapp_estimate_replies').insert({
    attempt_id: attemptId, company_id: companyId, project_id: projectId,
    body_hash: bodyHash, status: 'dispatching',
  })
  if (reserveError?.code === '23505') {
    const { data, error } = await svc.from('whatsapp_estimate_replies').select('provider_message_id')
      .eq('company_id', companyId).eq('project_id', projectId).eq('attempt_id', attemptId).eq('status', 'sent')
      .eq('body_hash', bodyHash)
      .maybeSingle()
    if (error) throw new Error('Could not recover the accepted estimate reply', { cause: error })
    return data?.provider_message_id ?? null
  }
  if (reserveError) throw new Error('Could not reserve the WhatsApp estimate reply', { cause: reserveError })

  let wamid: string | null
  try {
    wamid = await sendWhatsAppMessage(
      ownerPhone, { type: 'text', text: { body } },
      { companyId, purpose: billable ? 'bot_reply' : 'ops', billable }
    )
  } catch (error) {
    if (isExplicitWhatsAppSendRejection(error)) {
      const released = await svc.from('whatsapp_estimate_replies').delete()
        .eq('company_id', companyId).eq('attempt_id', attemptId).eq('status', 'dispatching')
      if (released.error) throw new Error('Could not release a rejected WhatsApp reply', { cause: released.error })
      throw error
    }
    wamid = null
  }

  const { error } = await svc.from('whatsapp_estimate_replies').update({
    status: wamid ? 'sent' : 'unverified',
    provider_message_id: wamid,
    updated_at: new Date().toISOString(),
  }).eq('company_id', companyId).eq('attempt_id', attemptId).eq('status', 'dispatching')
  // The reservation still blocks replay if the update fails after Meta accepted.
  if (error || !wamid) console.warn('[WhatsApp] estimate reply requires review', { attemptId, projectId })
  return wamid
}
