import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { actionRegenerate } from '@/lib/whatsapp/confirm-actions'
import { waGenerationAttemptId, debitWhatsAppEstimate } from '@/lib/whatsapp/credits'
import { generateEstimateForProject } from '@/lib/services/generate-estimate'

vi.mock('@/lib/services/generate-estimate', () => ({ generateEstimateForProject: vi.fn() }))
vi.mock('@/lib/whatsapp/credits', async (load) => ({
  ...await load<typeof import('@/lib/whatsapp/credits')>(),
  debitWhatsAppEstimate: vi.fn(),
}))

const scope = {
  companyId: 'company', ownerPhone: '+15550001111', messageId: 'wamid.1',
  session: { id: 'session', state: 'awaiting_confirm', draft_estimate_id: 'before', draft_project_id: 'project' },
}
function database() {
  const query = { select: () => query, eq: () => query, single: async () => ({ data: { total: 75 } }) }
  const rpc = vi.fn(async (name: string) => ({
    data: name === 'whatsapp_claim_estimate_command' ? { status: 'claimed', command_id: 'durable-command' } : null,
    error: null,
  }))
  return { from: () => query, rpc } as unknown as SupabaseClient
}

describe('WhatsApp regeneration costs', () => {
  beforeEach(() => vi.resetAllMocks())
  it('correlates the real generation spend and debit to the durable command', async () => {
    vi.mocked(generateEstimateForProject).mockResolvedValue({ estimateId: 'after' } as Awaited<ReturnType<typeof generateEstimateForProject>>)
    await actionRegenerate(scope, database())
    const attemptId = waGenerationAttemptId('regenerate:durable-command')
    expect(generateEstimateForProject).toHaveBeenCalledWith('company', 'project', expect.objectContaining({
      costContext: {companyId:'company',projectId:'project',attemptId},
    }))
    expect(debitWhatsAppEstimate).toHaveBeenCalledExactlyOnceWith({companyId:'company',attemptId})
  })
  it('does not debit when generation fails', async () => {
    vi.mocked(generateEstimateForProject).mockRejectedValue(new Error('Generation unavailable'))
    await expect(actionRegenerate(scope, database())).rejects.toThrow('Generation unavailable')
    expect(debitWhatsAppEstimate).not.toHaveBeenCalled()
  })
})
