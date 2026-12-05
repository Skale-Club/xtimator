import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireServiceClient } from '@/lib/supabase/service'
import { getBillingConfig } from '@/lib/billing/billing-config'
import { creditsForCost, markupFor, type MarkupOp } from '@/lib/billing/markup-ops'
import { notify } from '@/lib/notifications/dispatch'
import { buildNotificationCopy } from '@/lib/notifications/copy'
import { triggerAutoTopupIfNeeded } from '@/lib/billing/auto-topup'
import { notifyOps } from '@/lib/observability/ops-alert'
import { currentMonthlyCreditWindow } from '@/lib/billing/credit-window'
import { isTopupEligible } from '@/lib/billing/topup-eligibility'
import { BUY_CREDITS_PATH, SUBSCRIBE_PATH } from '@/lib/billing/billing-links'

/**
 * Best-effort ops alert for a swallowed credit-ledger write failure. Shared by
 * recordCreditDebit / grantCredits / reconcileBalance so a broken RPC (or any
 * other write-path failure) surfaces to ops instead of vanishing into
 * console.warn. Hour-bucketed dedupe key so a persistently broken RPC pages
 * once per company per hour, not once per call.
 */
function notifyCreditLedgerWriteFailed(companyId: string, op: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err)
  void notifyOps({
    kind: 'credit_ledger_write_failed',
    severity: 'error',
    title: 'Credit ledger write failed',
    message: `${companyId} ${op} failed: ${msg}`,
    dedupeKey: `credit_ledger_write_failed:${companyId}:${new Date().toISOString().slice(0, 13)}`,
  })
}

/**
 * Phase 112 — Credit Ledger metering CORE (CREDIT-02/03/04/05/06/07).
 *
 * Converts the real AI cost captured in Phase 110 into a credit debit, grants
 * credits, reads/checks the fast cached balance, and reconciles the cache to
 * the append-only ledger. Composed entirely from existing repo primitives:
 *   - never-throw best-effort write shape  → mirrors lib/billing/record-ai-cost.ts
 *   - check-then-insert + 23505 swallow    → mirrors lib/quota.ts recordUsage
 *   - runtime billing params               → lib/billing/billing-config.ts (Phase 111)
 *
 * WHY THIS FILE EXISTS (and NOT record-ai-cost.ts): the Phase-110 measure-only
 * CI guard (tests/unit/billing/measure-only-invariant.test.ts) fails the build
 * if the tokens credit/debit/ledger/balance/markup — or any charging import —
 * appear in lib/billing/record-ai-cost.ts. The debit therefore deliberately
 * lives here, fired from the call sites, leaving the cost-capture module
 * measure-only. This module is the FIRST real consumer of getBillingConfig
 * (the Phase-111 dormancy guard allowlists it).
 *
 * Enforcement is OFF by default (billing_config.enforcementEnabled === false):
 * debits RECORD but checkCredits NEVER blocks until Phase 116 calibration.
 *
 * null vs 0 discipline: a null/absent realCostUsd produces NO debit (never
 * `?? 0`). CREDIT-07 (MCP conversation = zero credit) holds BY CONSTRUCTION —
 * there is no channel branch; an op that spent nothing simply records nothing.
 */

// estimate, photo_batch, audio_minutes, price_research; chat (SEED-055 Phase D,
// per turn, app/api/chat/route.ts); messaging (Phase 2b, one aggregated line per
// company per run, lib/inngest/functions/debit-messaging-costs.ts); refine (AI
// edit, 20261119210000). Each is debited at its own markup (markup-ops.ts).
export type DebitOperationType = MarkupOp

/** Idempotency key for a debit: `${attemptId}:debit:${op}` (retry-stable per attempt+op). */
export function debitIdemKey(attemptId: string, op: string, runKey?: string): string {
  return runKey ? `${attemptId}:debit:${op}:${runKey}` : `${attemptId}:debit:${op}`
}

/**
 * Record a credit debit for one AI operation. Best-effort, idempotent, never
 * throws. credits = creditsForCost(realCostUsd, markup, creditUnitUsd): rounded,
 * and at least 1 credit for any real cost; a null or zero cost is a no-op (no row). Reads the cached
 * companies.credit_balance, writes the ledger row, and updates the cache in
 * the same service-role write.
 */
/**
 * Billing v2 (BYOK): true when the company runs on its OWN OpenRouter key.
 * BYOK companies pay their own AI bill, so platform credits neither debit nor
 * gate them. Central helper so every billing touchpoint shares one definition.
 * Never throws — a read failure resolves to false (bill normally).
 */
async function isByokCompany(
  supabase: SupabaseClient,
  companyId: string
): Promise<boolean> {
  try {
    const { data } = await supabase
      .from('companies')
      .select('byok_enabled')
      .eq('id', companyId)
      .maybeSingle()
    return Boolean((data as { byok_enabled?: boolean | null } | null)?.byok_enabled)
  } catch {
    return false
  }
}

export type DebitInput = {
  companyId: string
  operationType: DebitOperationType
  realCostUsd: number | null
  attemptId: string
  /**
   * Optional per-run discriminator for ops that can legitimately run more than
   * once under the SAME attemptId (e.g. a second photo analysis in one capture
   * attempt). Stable across Inngest retries of one run (pass the event's
   * requestId), unique across runs. Absent = the per-attempt key (unchanged).
   */
  runKey?: string
}

/** What a debit attempt did. 'debited' and 'already_applied' both mean the ledger holds the row. */
export type DebitOutcome =
  | 'debited'
  | 'already_applied'
  | 'no_cost'
  | 'byok'
  | 'below_minimum'
  | 'not_metered'

/**
 * Core of recordCreditDebit. THROWS on an RPC failure (the public wrappers
 * swallow it); returns what happened otherwise so a caller that must know
 * (the messaging debit job) can tell "debited" from "rounded to zero".
 * `ignoreByok`: messaging is not AI, so a BYOK company (own OpenRouter key)
 * still pays for the WhatsApp/SMS/email we send for it.
 */
async function executeCreditDebit(
  input: DebitInput,
  opts: { ignoreByok?: boolean } = {}
): Promise<DebitOutcome> {
    // null cost → no debit (NEVER guess; null-vs-0 discipline from Phase 110).
    // A zero cost has nothing to charge either.
    if (input.realCostUsd == null || !(input.realCostUsd > 0)) return 'no_cost'

    const svc = requireServiceClient()

    // Billing v2 (BYOK): the op ran on the company's OWN key — nothing to debit.
    if (!opts.ignoreByok && (await isByokCompany(svc, input.companyId))) return 'byok'

    const cfg = await getBillingConfig()
    const markup = markupFor(cfg, input.operationType)
    // At least 1 credit for any real cost (owner decision 2026-11-20).
    const credits = creditsForCost(input.realCostUsd, markup, cfg.creditUnitUsd)
    if (credits <= 0) return 'below_minimum'

    // Phase 3 (3.9): honour billing_config.meteredOperations. An op explicitly
    // switched OFF (=== false) is absorbed, not debited. An op that is simply
    // not listed stays metered: the stored map REPLACES the defaults wholesale
    // (shallow merge in getBillingConfig), so a row saved before an op existed
    // (e.g. 'chat') would otherwise silently stop debiting in production.
    // Empty/absent map = everything metered (previous behavior).
    if (cfg.meteredOperations?.[input.operationType] === false) return 'not_metered'

    const key = debitIdemKey(input.attemptId, input.operationType, input.runKey)

    // Atomic RPC (SEED-055 Phase B): locks the company row, drains the credit
    // lots (monthly -> signup -> the rest by soonest expiry; any shortfall goes
    // to credit_debt), writes ONE ledger row with the per-lot split and
    // refreshes credit_balance in a single transaction. `previous` is read only
    // for the low-balance-crossing notification below; it is not used to
    // compute the new balance.
    const previous = await readCachedBalance(svc, input.companyId)
    const { data: rpcData, error: rpcError } = await svc.rpc('consume_credits', {
      p_company_id: input.companyId,
      p_credits: credits,
      p_operation_type: input.operationType,
      p_ref_id: input.attemptId,
      p_real_cost_usd: input.realCostUsd,
      p_markup: markup,
      p_idempotency_key: key,
    })
    if (rpcError) {
      throw new Error(`recordCreditDebit RPC failed: ${rpcError.message}`)
    }
    const result = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { balance_after: number; applied: boolean }
      | undefined
    if (!result?.applied) return 'already_applied' // idempotent no-op — already recorded by a concurrent/retried call
    const balanceAfter = result.balance_after
    const current = previous

    // Phase 115 (CREDITUI-02): best-effort low-balance heads-up. `void` so a
    // notification delay never blocks the debit return; the helper is itself
    // self-guarded (never throws). cfg is already in scope (read above). No
    // userId in this scope — pass null (notify tolerates it, like quota).
    void notifyLowCreditBalance({
      companyId: input.companyId,
      userId: null,
      previousBalance: current,
      newBalance: balanceAfter,
      thresholds: cfg.lowBalanceThresholds,
    })

    // Phase 153 (CREDITUI-07): best-effort auto-top-up trigger. `void` so a
    // Stripe/DB delay never blocks the debit return; the helper is itself
    // never-throw (fails closed on any lock/charge/DB error).
    void triggerAutoTopupIfNeeded({
      companyId: input.companyId,
      newBalance: balanceAfter,
    })
    return 'debited'
}

export async function recordCreditDebit(input: DebitInput): Promise<void> {
  try {
    await executeCreditDebit(input)
  } catch (err) {
    // Best-effort: a ledger-write failure must NEVER break generation.
    console.warn('[recordCreditDebit] swallowed write failure:', err)
    notifyCreditLedgerWriteFailed(input.companyId, 'recordCreditDebit', err)
  }
}

/**
 * Phase 2b: debit the aggregated messaging cost of ONE batch. Same formula as
 * recordCreditDebit (creditsForCost: rounded once, at least 1 credit,
 * over the whole batch) but (a) BYOK does NOT skip it - messaging is not AI -
 * and (b) it reports the outcome. Idempotent on `messaging:<companyId>:<batchId>`
 * (the ledger key is that attempt id + ':debit:messaging'), so re-running the
 * same batch after a crash never double-charges. Resolves 'failed' (never
 * throws) when the ledger write fails; the caller keeps the batch and retries.
 */
export async function recordMessagingDebit(input: {
  companyId: string
  realCostUsd: number
  batchId: string
}): Promise<DebitOutcome | 'failed'> {
  try {
    return await executeCreditDebit(
      {
        companyId: input.companyId,
        operationType: 'messaging',
        realCostUsd: input.realCostUsd,
        attemptId: `messaging:${input.companyId}:${input.batchId}`,
      },
      { ignoreByok: true }
    )
  } catch (err) {
    console.warn('[recordMessagingDebit] write failure:', err)
    notifyCreditLedgerWriteFailed(input.companyId, 'recordMessagingDebit', err)
    return 'failed'
  }
}

/** UTC month key `YYYY-MM` for per-month dedupe (local copy of the lib/quota.ts
 * helper — kept local to avoid coupling credit-ledger to the quota module). */
function monthKey(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
}

/**
 * Phase 115 (CREDITUI-02) — best-effort low-balance notification, mirroring
 * `notifyQuotaThresholds` (lib/quota.ts). Fires only on a DOWNWARD crossing of a
 * configured threshold, deduped per company + threshold + month so the owner is
 * pinged at most once per threshold per billing month.
 *
 * Reuses the EXISTING billing-category events (`quota.exhausted` for the zero
 * state, `quota.80pct` for a low non-zero crossing) — no new EventType.
 *
 * Copy (SEED-055 Phase E): credits are the only wall, so the message says so
 * plainly and carries one CTA - "Subscribe to Pro" for a company that is not a
 * live Pro subscriber, "Buy credits" for one that is (see `creditCtaFor`).
 *
 * Never throws (best-effort) — a notification failure must never break the
 * credit debit write that triggered it.
 */
/**
 * The single CTA the credit alerts push: top-ups are Pro-only (isTopupEligible),
 * so a non-subscriber is told to subscribe and a live subscriber to buy credits.
 * Falls back to the subscribe CTA if the company row cannot be read.
 */
async function creditCtaFor(companyId: string): Promise<string> {
  try {
    const svc = requireServiceClient()
    const { data } = await svc
      .from('companies')
      .select('tier, stripe_subscription_status, stripe_subscription_id')
      .eq('id', companyId)
      .maybeSingle()
    const row = data as {
      tier?: string | null
      stripe_subscription_status?: string | null
      stripe_subscription_id?: string | null
    } | null
    if (row && isTopupEligible(row.tier, row.stripe_subscription_status, row.stripe_subscription_id)) {
      return 'Buy credits'
    }
  } catch {
    /* fall through to the subscribe CTA */
  }
  return 'Subscribe to Pro'
}

/**
 * Credits plan 2026-11-20: the alerts used to dedupe per calendar month, so an
 * owner who bought a pack and ran low again the same month heard nothing. The
 * dedupe window is now "since the last credit grant": any purchase, renewal or
 * adjustment opens a new window. Falls back to the month if the ledger cannot
 * be read.
 */
async function creditAlertWindow(companyId: string): Promise<string> {
  try {
    const svc = requireServiceClient()
    const { data } = await svc
      .from('credit_ledger')
      .select('created_at')
      .eq('company_id', companyId)
      .gt('delta_credits', 0)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const at = (data as { created_at?: string } | null)?.created_at
    if (at) return `g${new Date(at).getTime()}`
  } catch {
    /* fall through to the month */
  }
  return monthKey()
}

/** Where the alert's link lands: the packs for a subscriber, the Pro offer otherwise. */
function creditAlertLink(cta: string): string {
  return cta === 'Buy credits' ? BUY_CREDITS_PATH : SUBSCRIBE_PATH
}

export async function notifyLowCreditBalance(params: {
  companyId: string
  userId?: string | null
  previousBalance: number
  newBalance: number
  thresholds?: number[]
  retryWhatsApp?: boolean
}): Promise<void> {
  const { companyId, userId, previousBalance, newBalance, thresholds } = params

  try {
    // Zero / exhausted state takes precedence over any low-threshold crossing.
    // Dedupe key shares the quota namespace (`quota-exhausted-…`) so the credit
    // meter and the count meter can never DOUBLE-ping the owner in the same
    // month — whichever fires first wins (they mean the same thing to the user).
    if (previousBalance > 0 && newBalance <= 0) {
      const ctx = { creditCta: await creditCtaFor(companyId) }
      const window = await creditAlertWindow(companyId)
      const copy = buildNotificationCopy('quota.exhausted', ctx)
      await notify({
        companyId,
        userId: userId ?? null,
        eventType: 'quota.exhausted',
        title: copy.title,
        body: copy.body,
        copyContext: ctx,
        linkUrl: creditAlertLink(ctx.creditCta),
        channels: { inApp: true, email: true },
        metadata: { dedupe_key: `quota-exhausted-${companyId}-${window}` },
      })
      const { queueWhatsAppCreditNotice } = await import('@/lib/whatsapp/credit-notices')
      await queueWhatsAppCreditNotice(companyId, 'exhausted', newBalance, window)
      return
    }

    // Low (non-zero) crossing — fire at most ONCE, for the highest threshold the
    // balance crossed downward on this debit.
    const sorted = [...(thresholds ?? (await getBillingConfig()).lowBalanceThresholds)]
      .sort((a, b) => b - a)
    const crossed = sorted.find(
      (t) => t > 0 && previousBalance > t && newBalance <= t
    )
    if (crossed === undefined) return

    // Same unified namespace as notifyQuotaThresholds' 80% ping (`quota-80-…`):
    // "you're running low" reaches the owner at most once per month regardless
    // of which meter (count or credit) crossed first.
    const ctx = { creditCta: await creditCtaFor(companyId) }
    const window = await creditAlertWindow(companyId)
    const copy = buildNotificationCopy('quota.80pct', ctx)
    await notify({
      companyId,
      userId: userId ?? null,
      eventType: 'quota.80pct',
      title: copy.title,
      body: copy.body,
      copyContext: ctx,
      linkUrl: creditAlertLink(ctx.creditCta),
      metadata: { dedupe_key: `quota-80-${companyId}-${window}` },
    })
    const { queueWhatsAppCreditNotice } = await import('@/lib/whatsapp/credit-notices')
    await queueWhatsAppCreditNotice(companyId, 'low', newBalance, window)
  } catch (error) {
    if (params.retryWhatsApp) throw error
    console.warn('[credits] Credit notice could not be queued')
  }
}

/**
 * Grant (or top-up) credits — a POSITIVE delta row + balance bump. Best-effort,
 * idempotent, never throws. Ships DORMANT this phase: Phase 113's invoice.paid
 * webhook is the first caller. Dedup by idempotencyKey when provided.
 */
/**
 * `applied: true` iff this call newly recorded a ledger row and bumped the
 * balance. `applied: false` covers every non-write outcome — a no-op
 * (credits <= 0), an idempotent replay of an already-recorded key, AND a
 * swallowed failure — callers that need to know "did the credits actually
 * land" (e.g. auto-topup verifying a charge landed credits) must check this
 * flag rather than assuming a resolved promise means success.
 */
export type CreditLotSource = 'signup' | 'monthly' | 'topup' | 'adjust'

/**
 * Credits plan 2026-11-20: tell Inngest the company has credits again, so any
 * run paused for credits (lib/inngest/credit-pause.ts) carries on. Fire and
 * forget: a lost event only means the pause waits for the next grant or the
 * owner's retry, and it must never fail the grant that triggered it.
 */
function announceCreditsGranted(companyId: string, credits: number, source: string): void {
  void (async () => {
    try {
      const [{ inngest }, { EVENT_CREDITS_GRANTED }] = await Promise.all([
        import('@/lib/inngest/client'),
        import('@/lib/inngest/events'),
      ])
      await inngest.send({ name: EVENT_CREDITS_GRANTED, data: { companyId, credits, source } })
    } catch (err) {
      console.warn('[credits] credits.granted event not sent:', err instanceof Error ? err.message : err)
    }
  })()
}

export async function grantCredits(input: {
  companyId: string
  credits: number
  reason: 'grant' | 'topup' | 'adjust'
  /** Which kind of lot the credits land in (drives consumption order). */
  source: CreditLotSource
  /** ISO timestamp the lot expires at; null/absent = never expires. */
  expiresAt?: string | null
  /** Billing-period identifier for subscription lots (Phase C). */
  periodKey?: string | null
  refId?: string | null
  idempotencyKey?: string | null
  /** Money has already moved: fail the caller so durable fulfillment retries. */
  throwOnError?: boolean
}): Promise<{ applied: boolean }> {
  try {
    if (!(input.credits > 0)) return { applied: false }
    const svc = requireServiceClient()

    // Atomic RPC (SEED-055 Phase B): creates the lot, pays down any credit_debt
    // first, writes the ledger row and refreshes credit_balance in ONE locked
    // transaction. `applied: false` means a concurrent/retried call already
    // recorded this exact idempotencyKey; nothing further to do.
    const { data: rpcData, error: rpcError } = await svc.rpc('grant_credit_lot', {
      p_company_id: input.companyId,
      p_source: input.source,
      p_credits: input.credits,
      p_expires_at: input.expiresAt ?? null,
      p_period_key: input.periodKey ?? null,
      p_ref_id: input.refId ?? null,
      p_idempotency_key: input.idempotencyKey ?? null,
      p_reason: input.reason,
    })
    if (rpcError) {
      throw new Error(`grantCredits RPC failed: ${rpcError.message}`)
    }
    const result = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { applied?: boolean }
      | undefined
    if (typeof result?.applied !== 'boolean') throw new Error('Credit grant returned no durable result')
    const applied = Boolean(result?.applied)
    if (applied) announceCreditsGranted(input.companyId, input.credits, input.source)
    return { applied }
  } catch (err) {
    console.warn('[grantCredits] swallowed write failure:', err)
    notifyCreditLedgerWriteFailed(input.companyId, 'grantCredits', err)
    if (input.throwOnError) throw err
    return { applied: false }
  }
}

/** Best-effort read of the cached balance — used only for notification
 * before/after comparisons, never to compute a write. */
async function readCachedBalance(svc: SupabaseClient, companyId: string): Promise<number> {
  const { data } = await svc
    .from('companies')
    .select('credit_balance')
    .eq('id', companyId)
    .single()
  return (data as { credit_balance?: number } | null)?.credit_balance ?? 0
}

/**
 * Pre-op balance gate (CREDIT-05 / Billing v2). Reads the cached
 * companies.credit_balance via the INJECTED client (mirror checkQuota in
 * lib/quota.ts) and reports {allowed, balance, shortfall}.
 *
 * Billing v2 semantics:
 *   - Credits are THE customer-facing meter; this gate is the free-tier wall
 *     (signup grant spent → blocked with an upgrade affordance).
 *   - BYOK companies (own OpenRouter key, super-admin flag) are ALWAYS allowed —
 *     they pay their own AI bill, so the platform balance is irrelevant.
 *   - enforcementEnabled=false (admin panel) reverts to record-only: never
 *     block, still report shortfall for UI.
 *
 * `opts.failClosed` (owner decision, paid AI dispatch paths): when the balance
 * cannot be read or resolved, return `{ allowed: false, unavailable: true }`
 * instead of failing open, so the caller dispatches nothing and tells the user
 * to retry. The default stays fail-open for callers that did not opt in
 * (WhatsApp, chat/MCP).
 */
export async function checkCredits(
  supabase: SupabaseClient,
  companyId: string,
  // Required (no default): with a silent `0` the shortfall is always 0, so an
  // enforcement-ON gate would pass regardless of balance. A gate caller passes
  // the op's estimated cost (>= 1 blocks an empty balance); an affordance-only
  // read passes 0 on purpose (see app/api/generate-estimate/route.ts).
  estimatedCredits: number,
  opts?: { failClosed?: boolean }
): Promise<{ allowed: boolean; balance: number; shortfall: number; unavailable?: boolean }> {
  const { data, error: readError } = await supabase
    .from('companies')
    .select('credit_balance, byok_enabled')
    .eq('id', companyId)
    .single()
  if (opts?.failClosed && (readError || !data)) {
    console.warn('[checkCredits] balance read failed, failing closed:', readError)
    return { allowed: false, balance: 0, shortfall: estimatedCredits, unavailable: true }
  }
  const row = data as { credit_balance?: number; byok_enabled?: boolean | null } | null
  const balance = row?.credit_balance ?? 0
  const shortfall = Math.max(0, estimatedCredits - balance)

  // Billing v2 (BYOK): own key → never gated by platform credits.
  if (row?.byok_enabled) {
    return { allowed: true, balance, shortfall: 0 }
  }

  const cfg = await getBillingConfig()
  if (!cfg.enforcementEnabled) {
    // Record-only mode: never block (still report shortfall for UI).
    return { allowed: true, balance, shortfall }
  }

  // Enforcement ON: decide from the SAME resolution assertCanCreate uses, so a
  // lapsed subscriber holding only top-up lots (not spendable) is refused here
  // too. Lazy import: access-state already lazily imports this module for the
  // signup self-heal, so neither side has a module-init cycle.
  try {
    const { resolveSpendable } = await import('@/lib/billing/access-state')
    const r = await resolveSpendable(companyId, estimatedCredits, supabase)
    if (r.exempt) return { allowed: true, balance, shortfall: 0 }
    return { allowed: r.ok, balance: r.balance, shortfall: Math.max(0, estimatedCredits - r.balance) }
  } catch (err) {
    if (opts?.failClosed) {
      console.warn('[checkCredits] spendable-balance resolution failed, failing closed:', err)
      return { allowed: false, balance, shortfall, unavailable: true }
    }
    // Fail-open on infrastructure errors (matches access-guard): a broken read
    // must not lock every company out. Debits still record; the ledger and
    // reconcileBalance are the backstop.
    console.warn('[checkCredits] spendable-balance resolution failed, failing open:', err)
    return { allowed: true, balance, shortfall }
  }
}

/**
 * Billing v2: the free tier's entire allowance — a ONE-TIME signup credit grant
 * for a company's FIRST-company signup ("the free tier IS the trial": no clock,
 * just this balance). Idempotent via the ledger key `signup:{companyId}` so a
 * retried signup action can never double-grant. Grant size lives in
 * billing_config.signupCreditGrant (runtime-tunable, no deploy).
 *
 * Never throws (grantCredits is itself never-throw) — a grant failure must not
 * break onboarding; the backstop is support re-running the grant.
 */
export async function grantSignupCredits(companyId: string): Promise<{ applied: boolean }> {
  const cfg = await getBillingConfig()
  return grantCredits({
    companyId,
    credits: cfg.signupCreditGrant,
    reason: 'grant',
    source: 'signup',
    expiresAt: null,
    refId: 'signup',
    idempotencyKey: `signup:${companyId}`,
  })
}

/**
 * SEED-055 Phase C: grant the company's MONTHLY lot for the window containing
 * `now`, derived from `periodEnd` (the end of the Stripe period the subscription
 * is paid through). Monthly sub: the window is the billing period. Annual sub:
 * the current monthly anniversary window (see lib/billing/credit-window.ts).
 *
 * Idempotent on `grant:{companyId}:{periodKey}` - the SINGLE dedup authority
 * shared by the invoice.paid arm, the checkout.session.completed arm and the
 * daily cron, so whichever lands first grants and the others no-op. The RPC
 * expires the company's previous monthly lot(s) in the same transaction, but
 * only when this key is new, so a redelivered event never expires the lot it
 * already granted.
 *
 * `credits` is the caller-resolved tier grant (always
 * getBillingConfig().tiers[tier].monthlyCreditGrant). Never throws; returns
 * `applied: true` only when a NEW lot landed. A null window (period lapsed /
 * unpaid), a non-positive grant and an already-granted key resolve to
 * `applied: false`; a swallowed write failure resolves to `applied: false`
 * with `failed: true` so a batch caller (the daily cron) can tell "nothing to
 * do" from "the RPC is broken".
 */
export async function grantMonthlyLot(input: {
  companyId: string
  credits: number
  periodEnd: Date
  now?: Date
  refId?: string | null
}): Promise<{ applied: boolean; failed?: boolean }> {
  try {
    if (!(input.credits > 0)) return { applied: false }
    const window = currentMonthlyCreditWindow(input.periodEnd, input.now ?? new Date())
    if (!window) return { applied: false }

    const svc = requireServiceClient()
    const { data: rpcData, error: rpcError } = await svc.rpc('grant_monthly_lot', {
      p_company_id: input.companyId,
      p_credits: input.credits,
      p_period_key: window.periodKey,
      p_expires_at: window.end.toISOString(),
      p_ref_id: input.refId ?? null,
      p_idempotency_key: `grant:${input.companyId}:${window.periodKey}`,
    })
    if (rpcError) {
      throw new Error(`grantMonthlyLot RPC failed: ${rpcError.message}`)
    }
    const result = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { applied?: boolean }
      | undefined
    const applied = Boolean(result?.applied)
    if (applied) announceCreditsGranted(input.companyId, input.credits, 'monthly')
    return { applied }
  } catch (err) {
    console.warn('[grantMonthlyLot] swallowed write failure:', err)
    notifyCreditLedgerWriteFailed(input.companyId, 'grantMonthlyLot', err)
    return { applied: false, failed: true }
  }
}

/**
 * SEED-055 Phase C: expire the company's live monthly lot(s) immediately -
 * cancellation / unpaid subscription. Idempotent (a second call finds nothing
 * live). Never throws; returns the number of lots expired (0 on failure).
 */
export async function closeMonthlyLots(
  companyId: string,
  refId: string | null = null,
): Promise<{ expired: number }> {
  try {
    const svc = requireServiceClient()
    const { data: rpcData, error: rpcError } = await svc.rpc('close_monthly_lots', {
      p_company_id: companyId,
      p_ref_id: refId,
    })
    if (rpcError) {
      throw new Error(`closeMonthlyLots RPC failed: ${rpcError.message}`)
    }
    const result = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { expired?: number }
      | undefined
    return { expired: Number(result?.expired ?? 0) || 0 }
  } catch (err) {
    console.warn('[closeMonthlyLots] swallowed write failure:', err)
    notifyCreditLedgerWriteFailed(companyId, 'closeMonthlyLots', err)
    return { expired: 0 }
  }
}

/**
 * Repair the cached balance from the credit lots (SEED-055 Phase B invariant):
 *   credit_balance = SUM(remaining of non-expired lots) - credit_debt
 * Best-effort, never throws; returns the computed balance (0 on failure).
 * Summed TS-side for symmetry/testability with the rest of the module.
 */
export async function reconcileBalance(companyId: string): Promise<number> {
  try {
    const svc = requireServiceClient()
    const [lotsRes, companyRes] = await Promise.all([
      svc
        .from('credit_lots')
        .select('remaining, expires_at')
        .eq('company_id', companyId),
      svc.from('companies').select('credit_debt').eq('id', companyId).maybeSingle(),
    ])
    const lots =
      (lotsRes.data as Array<{ remaining?: number; expires_at?: string | null }> | null) ?? []
    const debt = (companyRes.data as { credit_debt?: number } | null)?.credit_debt ?? 0
    const now = Date.now()
    const live = lots.reduce((acc, l) => {
      const expired = l.expires_at != null && new Date(l.expires_at).getTime() <= now
      return expired ? acc : acc + (l.remaining ?? 0)
    }, 0)
    const balance = live - debt

    await svc.from('companies').update({ credit_balance: balance }).eq('id', companyId)
    return balance
  } catch (err) {
    console.warn('[reconcileBalance] swallowed write failure:', err)
    notifyCreditLedgerWriteFailed(companyId, 'reconcileBalance', err)
    return 0
  }
}

/**
 * Sweep credit lots past their expiry (SEED-055 Phase B): calls the
 * expire_credit_lots RPC, which writes an `expire` ledger row per lapsed lot,
 * zeroes it and refreshes each affected company's cached balance. Returns the
 * number of lots expired. Never throws — a failure raises an ops alert and
 * resolves to 0 (the hourly cron simply tries again).
 */
export async function expireCreditLots(): Promise<number> {
  try {
    const svc = requireServiceClient()
    const { data, error } = await svc.rpc('expire_credit_lots')
    if (error) {
      throw new Error(`expireCreditLots RPC failed: ${error.message}`)
    }
    const n = Array.isArray(data) ? data[0] : data
    return typeof n === 'number' ? n : Number(n ?? 0) || 0
  } catch (err) {
    console.warn('[expireCreditLots] swallowed failure:', err)
    notifyCreditLedgerWriteFailed('*', 'expireCreditLots', err)
    return 0
  }
}
