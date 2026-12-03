/**
 * Phase 2b - hourly debit of messaging costs (WhatsApp / SMS / email) in credits.
 *
 * Every message sent on a customer's behalf is recorded in `messaging_cost_events`
 * (see lib/billing/messaging-events.ts). This job turns the billable, priced,
 * not-yet-debited rows of each company into ONE credit debit per company per run
 * (operation 'messaging', shown to the customer as a single "Messages" line), via
 * recordMessagingDebit (lib/billing/credit-ledger.ts): credits =
 * creditsForCost(sum(cost_usd), markup, creditUnitUsd), rounded ONCE over the whole
 * batch (many sub-credit messages add up before rounding) and at least 1 credit
 * for a batch with any cost (owner decision 2026-11-20).
 *
 * Which rows are debitable:
 *   - billable = true (welcome sequence, unknown-sender replies, OTP and ops alerts
 *     are platform costs: never debited);
 *   - cost_usd > 0 (NULL = not priced yet; 0 = free or failed);
 *   - WhatsApp only once Meta reported 'delivered' (Meta bills per delivered
 *     message), SMS/email as soon as they were recorded. A WhatsApp row still 'sent'
 *     after 48h is simply left alone: it is never priced, so never billed.
 *
 * Claim protocol (safe against two concurrent runs and against a crash):
 *   1. CLAIM: a conditional UPDATE sets debit_batch_id on the company's unclaimed
 *      rows and returns their sum and count (the WHERE re-checks under the row
 *      lock, so a concurrent run claims a disjoint set).
 *   2. DEBIT once, with ledger idempotency key derived from
 *      `messaging:<companyId>:<batchId>` (a retry of the same batch is a no-op).
 *   3. SETTLE: set debited_at on the batch (a batch with any cost debits at least
 *      1 credit). If the debit comes out at 0 credits (only with a config that
 *      prices nothing) the claim is RELEASED so the cost keeps accumulating. If the
 *      ledger write fails the claim is KEPT, and the next run's recovery pass
 *      retries the SAME batch id (idempotent), so nothing is double-charged or lost.
 *
 * BYOK: recordCreditDebit skips companies on their own OpenRouter key because that
 * only covers the AI bill. Messaging is not AI, so recordMessagingDebit ignores the
 * BYOK flag: a BYOK company still pays for the messages we send for it.
 */
import { randomUUID } from 'node:crypto'
import { inngest } from '@/lib/inngest/client'
import { requireServiceClient } from '@/lib/supabase/service'
import { recordMessagingDebit } from '@/lib/billing/credit-ledger'

export interface DebitMessagingCostsResult {
  /** Companies whose batch was debited (or confirmed already debited) this run. */
  debited: number
  /** Batches released because the total rounded to 0 credits (cost keeps accumulating). */
  carriedOver: number
  /** Claims or settlements that failed and will be retried. */
  failed: number
  /** Rows marked debited_at this run. */
  rowsSettled: number
}

type ServiceClient = ReturnType<typeof requireServiceClient>

type DebitBatch = {
  company_id: string
  debit_batch_id: string
  cost_usd: number | string
  row_count: number
}

/** Debit one claimed batch and settle its rows. */
async function settleBatch(svc: ServiceClient, batch: DebitBatch, result: DebitMessagingCostsResult): Promise<void> {
  const { company_id: companyId, debit_batch_id: batchId } = batch
  const realCostUsd = Number(batch.cost_usd)
  if (!Number.isFinite(realCostUsd) || realCostUsd <= 0) {
    result.failed += 1
    return
  }

  const outcome = await recordMessagingDebit({ companyId, realCostUsd, batchId })
  if (outcome === 'failed') {
    result.failed += 1 // keep the claim; recovery retries this same batch id
    return
  }

  const { error } = await svc
    .from('messaging_cost_events')
    .update(outcome === 'below_minimum' ? { debit_batch_id: null } : { debited_at: new Date().toISOString() })
    .eq('company_id', companyId)
    .eq('debit_batch_id', batchId)
    .is('debited_at', null)
  if (error) {
    console.warn('[debit-messaging-costs] settlement update failed')
    result.failed += 1
    return
  }

  if (outcome === 'below_minimum') {
    result.carriedOver += 1
  } else {
    result.debited += 1
    result.rowsSettled += batch.row_count
  }
}

export async function runDebitMessagingCosts(): Promise<DebitMessagingCostsResult> {
  const svc = requireServiceClient()
  const result: DebitMessagingCostsResult = { debited: 0, carriedOver: 0, failed: 0, rowsSettled: 0 }

  // The database returns one aggregate per batch, so PostgREST never clips the
  // amount debited while marking a larger set of rows as settled.
  const { data: stale, error: staleError } = await svc.rpc('pending_messaging_debit_batches')
  if (staleError) throw new Error('Could not read pending messaging debits')
  const releasedCompanies = new Set<string>()
  for (const batch of (stale ?? []) as DebitBatch[]) {
    const priorCarriedOver = result.carriedOver
    await settleBatch(svc, batch, result)
    if (result.carriedOver > priorCarriedOver) releasedCompanies.add(batch.company_id)
  }

  const { data: companies, error: companiesError } = await svc.rpc('pending_messaging_debit_companies')
  if (companiesError) throw new Error('Could not read companies with messaging debits')
  for (const { company_id: companyId } of (companies ?? []) as Array<{ company_id: string }>) {
    // A recovered batch below the minimum accumulates until the next run.
    if (releasedCompanies.has(companyId)) continue
    const { data, error } = await svc.rpc('claim_messaging_debit_batch', {
      p_company_id: companyId,
      p_batch_id: randomUUID(),
    })
    if (error) {
      console.warn('[debit-messaging-costs] claim failed')
      result.failed += 1
      continue
    }
    const batch = (data as DebitBatch[] | null)?.[0]
    if (batch) await settleBatch(svc, batch, result)
  }

  return result
}

export const debitMessagingCostsJob = inngest.createFunction(
  {
    id: 'debit-messaging-costs',
    // Hourly, offset from the credit-lot expiry sweep (minute 0).
    triggers: [{ cron: '10 * * * *' }],
    concurrency: { limit: 1 },
    retries: 3,
  },
  async ({ step }) => {
    return step.run('debit-messaging-costs', async () => runDebitMessagingCosts())
  },
)
