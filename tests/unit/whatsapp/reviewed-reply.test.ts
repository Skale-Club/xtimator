import { beforeEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { runConfirmationAgent } from '@/lib/whatsapp/agent'
import { runStandaloneConfirmation } from '@/lib/whatsapp/agent-tools'
import { getNumberedEstimate } from '@/lib/whatsapp/estimate-numbering'
import { loadCurrentSession, readEstimateReview } from '@/lib/whatsapp/session-commands'
import { sendWhatsAppMessage } from '@/lib/whatsapp/client'

vi.mock('@/lib/whatsapp/client', () => ({ sendWhatsAppMessage: vi.fn() }))
vi.mock('@/lib/whatsapp/conversations', () => ({ logOutboundMessage: vi.fn(async () => {}) }))
vi.mock('@/lib/whatsapp/owner-language', () => ({ resolveOwnerLanguage: async () => 'en' }))
vi.mock('@/lib/whatsapp/agent-tools', () => ({ makeConfirmationTools: vi.fn(), runStandaloneConfirmation: vi.fn() }))
vi.mock('@/lib/whatsapp/estimate-numbering', async (load) => ({
  ...await load<typeof import('@/lib/whatsapp/estimate-numbering')>(), getNumberedEstimate: vi.fn(),
}))
vi.mock('@/lib/whatsapp/session-commands', async (load) => ({
  ...await load<typeof import('@/lib/whatsapp/session-commands')>(), loadCurrentSession: vi.fn(), readEstimateReview: vi.fn(),
}))
const session = { id:'s', draft_project_id:'p', draft_estimate_id:'e', state:'awaiting_confirm', review_generation:'old' }
const review = {revision:'2030-01-01', clientId:'c', name:'Customer', email:'person@example.com', phone:'+15554449999', sections:[]}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(loadCurrentSession).mockResolvedValue(session)
  vi.mocked(readEstimateReview).mockResolvedValue(review)
  vi.mocked(getNumberedEstimate).mockResolvedValue({revision:review.revision, total:800, currencyCode:'USD', sections:[]})
  vi.mocked(sendWhatsAppMessage).mockResolvedValue('wamid.reply')
})

it.each(['SEND', 'change item 1.2 to 40'])('presents the current amount and masked destinations before acting on stale %s', async (text) => {
  const rpc=vi.fn(async (name:string) => ({data:name === 'whatsapp_bind_estimate_review', error:null}))
  await runConfirmationAgent(text,session,'co','+15550000',{rpc} as unknown as SupabaseClient,undefined,'wamid.request',true,null)
  expect(runStandaloneConfirmation).not.toHaveBeenCalled()
  const payload = vi.mocked(sendWhatsAppMessage).mock.calls[0][1] as {text:{body:string}}
  expect(payload.text.body).toContain('$800')
  expect(payload.text.body).toContain('9999')
  expect(payload.text.body).not.toContain(review.email)
  expect(rpc.mock.calls.map(([name])=>name)).toEqual(['whatsapp_review_is_current','whatsapp_bind_estimate_review'])
  expect(vi.mocked(sendWhatsAppMessage).mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[1])
})

it('does not bind a review the owner never received', async () => {
  vi.mocked(sendWhatsAppMessage).mockRejectedValue(new Error('Meta unavailable'))
  const rpc=vi.fn(async () => ({data:false,error:null}))
  await expect(runConfirmationAgent('SEND',session,'co','+15550000',{rpc} as unknown as SupabaseClient,undefined,'wamid.request',true,null))
    .rejects.toThrow('Meta unavailable')
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(runStandaloneConfirmation).not.toHaveBeenCalled()
})
