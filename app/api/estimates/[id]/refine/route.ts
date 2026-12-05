// app/api/estimates/[id]/refine/route.ts
//
// SEED-028 Phase C → Phase 101 (HARD-01, UNIFY-03): refine THROUGH the canonical graph.
//
// Accepts FormData with optional `instruction` (text), `audio` (file), and
// `photos[]` (image files), OR JSON `{ instruction }` (text-only back-compat).
// Audio + image + text are ingested via the SHARED `ingestMultimodal` module
// (one transcription/vision implementation with Phase-99 fallbacks), assembled
// into a single instruction, then handed to `buildRefineGraph` invoked INLINE
// (passthrough StepRunner). Refine thereby inherits the Phase-99 provider
// fallback + Phase-100 zod validation/retry + guardrails for free.
//
// This endpoint never writes the estimate to the database — refine is a PREVIEW.
// The caller dispatches the refined state into the editor (mark dirty) and
// persists later via saveEstimate. The response contract `{ success, refined,
// instruction }` + status codes (400/422/429/demo-guard) are byte-stable.

import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getEstimateById } from '@/lib/queries/estimate'
import type { EstimateOutput, EstimateSectionOutput } from '@/lib/ai/types'
import { ingestMultimodal } from '@/lib/estimate/ingest/multimodal'
import { buildRefineGraph } from '@/lib/estimate/graph/refine-graph'
import { makeRefineAdapter } from '@/lib/estimate/adapters/refine'
import { rateLimit } from '@/lib/ratelimit'
import { demoGuardResponse } from '@/lib/demo/guard'
import { asResponse, XtimatorError, throwIfNotFound, throwIfForbidden } from '@/lib/errors'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { checkCredits, recordCreditDebit } from '@/lib/billing/credit-ledger'
import { chargeableGenerationCostUsd } from '@/lib/billing/markup-ops'
import { getEstimatedCredits } from '@/lib/billing/estimated-credits'
import { creditBlockState } from '@/lib/billing/access-guard'
import { creditUnavailableResponse } from '@/lib/billing/credit-unavailable-response'
import { buildOverageAffordance } from '@/lib/billing/overage-affordance'
import { hasPlanCapability } from '@/lib/billing/plan-features'
import { isEstimateLocked } from '@/lib/estimate/lock'
import { requireServiceClient } from '@/lib/supabase/service'

const MAX_PHOTOS = 5

function getImageMimeType(file: Blob): string {
  switch (file.type) {
    case 'image/png':  return 'image/png'
    case 'image/webp': return 'image/webp'
    case 'image/gif':  return 'image/gif'
    default:           return 'image/jpeg'
  }
}

/** Map an audio MIME type to the container ext `transcribeAudioOR` expects. */
function extFromMime(type: string): string {
  switch (type) {
    case 'audio/mp4':  return 'mp4'
    case 'audio/mpeg': return 'mp3'
    case 'audio/webm': return 'webm'
    default:           return 'webm'
  }
}

/**
 * Debit the credits for the AI calls THIS attempt made, each under its own
 * operation (credit recalibration 2026-11-19): the edit model call(s) as
 * 'refine' (one call, the most expensive: platform retries are absorbed),
 * attached photos as 'photo_batch' and attached audio as 'audio_minutes', each at
 * its own markup. Every debit is idempotent on attemptId + operation, so the
 * early call (audio / photos with no usable instruction) and the final call
 * never charge the same spend twice. recordCreditDebit never throws; the whole
 * block is also try/catched so a read-back failure can never change the response.
 */
async function debitRefineAttempt(companyId: string, attemptId: string): Promise<void> {
  try {
    const svc = requireServiceClient()
    const { data } = await svc
      .from('ai_cost_events')
      .select('operation_type, real_cost_usd')
      .eq('attempt_id', attemptId)
      // 'estimate_retry': a schema-repair re-call on the same attempt (recordAICost).
      .in('operation_type', ['estimate', 'estimate_retry', 'vision', 'audio_minutes'])
    const rows = (data ?? []) as { operation_type: string; real_cost_usd: number | null }[]
    const costsOf = (types: string[]) =>
      rows.filter((r) => types.includes(r.operation_type)).map((r) => r.real_cost_usd)
    const sumKnown = (costs: Array<number | null>) => {
      const known = costs.filter((c): c is number => c != null)
      return known.length > 0 ? known.reduce((a, b) => a + b, 0) : null
    }
    const editCost = chargeableGenerationCostUsd(costsOf(['estimate', 'estimate_retry']))
    const photoCost = sumKnown(costsOf(['vision']))
    const audioCost = sumKnown(costsOf(['audio_minutes']))
    if (photoCost != null) {
      await recordCreditDebit({ companyId, operationType: 'photo_batch', realCostUsd: photoCost, attemptId })
    }
    if (audioCost != null) {
      await recordCreditDebit({ companyId, operationType: 'audio_minutes', realCostUsd: audioCost, attemptId })
    }
    if (editCost != null) {
      await recordCreditDebit({ companyId, operationType: 'refine', realCostUsd: editCost, attemptId })
    }
  } catch (err) {
    console.warn('[refine] credit-debit read-back failed (non-fatal):', err)
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: estimateId } = await params

    // Auth
    const supabase = await createClient()
    const { data: claimsData } = await supabase.auth.getClaims()
    const claims = claimsData?.claims ?? null
    if (!claims) {
      throw new XtimatorError('unauthorized', 'estimates', 'Not authenticated')
    }

    // Read-only demo: refine runs paid AI (Whisper + Vision + Claude). Block it.
    const blocked = await demoGuardResponse()
    if (blocked) return blocked

    // Security Review S05 — rate limit: refine runs Whisper + Vision + Claude
    // in a single request, so it is the most cost-amplifying endpoint.
    const rl = await rateLimit('refinePerMinute', claims.sub)
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many refine requests', code: 'rate_limit:refine' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter ?? 60) } }
      )
    }

    // Pre-launch audit fix (M-3): getActiveCompanyId() resolves via
    // company_members, so this works for STAFF members too — the previous
    // companies.user_id = claims.sub lookup only ever matched the account
    // owner.
    const companyId = await getActiveCompanyId()
    if (!companyId) {
      throw new XtimatorError('unauthorized', 'estimates', 'No company found')
    }

    // Fetch current estimate
    const estimate = await getEstimateById(supabase, estimateId)
    throwIfNotFound(estimate, 'estimates', 'Estimate not found')
    throwIfForbidden(estimate.company_id === companyId, 'estimates', 'Unauthorized')
    if (!estimate.is_current) {
      throw new XtimatorError(
        'bad_request',
        'estimates',
        'Cannot refine an old version. Switch to the current version first.'
      )
    }

    const targetBlocked = await demoGuardResponse({ companyId: estimate.company_id })
    if (targetBlocked) return targetBlocked

    // -------------------------------------------------------------------------
    // TRUST-02 (Phase 164 Plan 02) — freeze-on-send/sign guard. Same lock
    // coverage as saveEstimate (lib/actions/estimate.ts): reject when
    // isEstimateLocked({client_response}) is true (answered: lock-at-acceptance,
    // a merely SENT estimate stays editable) OR an
    // estimate_signatures row exists (Opus blocker #1 — sign/route.ts inserts
    // the signature BEFORE respondToEstimate and SWALLOWS a respond failure,
    // so a signed estimate can have client_response still null). Placed
    // BEFORE the credit gate / any paid call — a locked estimate must never
    // reach ingestMultimodal regardless of billing state.
    // -------------------------------------------------------------------------
    const { data: signatureRows } = await supabase
      .from('estimate_signatures')
      .select('id')
      .eq('estimate_id', estimateId)
      .limit(1)
    const hasSignature = !!signatureRows && signatureRows.length > 0
    if (isEstimateLocked(estimate) || hasSignature) {
      throw new XtimatorError(
        'estimate_locked',
        'estimates',
        'This estimate was answered by the client and is locked. If it was declined, revise and reopen it; if it was accepted, add a change order.'
      )
    }

    // -------------------------------------------------------------------------
    // Billing v2 (167-01 / BILL-01) — the credit gate. Mirrors
    // app/api/generate-estimate/route.ts:110-129's 402 contract byte-for-byte:
    // refine runs Whisper + Vision + Claude in one request (Security Review
    // S05: the most cost-amplifying endpoint) yet had NO credit gate at all
    // (v4.19 audit D1) — a zero-balance company could refine indefinitely at
    // platform cost while generate correctly blocked. Placed AFTER
    // auth/ownership, BEFORE ingestMultimodal — no paid call may precede it.
    // The authed `supabase` client is sufficient (the companies select inside
    // checkCredits is client-agnostic; recording.ts's createTextRecording
    // already calls checkCredits with this same authed-client shape).
    // (164-02 coordination: the TRUST-02 lock guard above now runs BEFORE
    // this gate, per the plan's locked ordering — auth → ownership/current →
    // LOCK → credit gate → paid work.)
    const credit = await checkCredits(supabase, companyId, await getEstimatedCredits('refine'), { failClosed: true })
    if (credit.unavailable) {
      return NextResponse.json(
        { error: 'service_unavailable', message: "We couldn't start this right now. Please try again." },
        { status: 503, headers: { 'Retry-After': '5' } }
      )
    }
    if (!credit.allowed) {
      const state = await creditBlockState(companyId, 'refine')
      // Balance unreadable on the re-check: retryable 503, never a paywall 402.
      if (state === 'unavailable') return creditUnavailableResponse()
      const affordance = buildOverageAffordance(credit)
      return NextResponse.json(
        {
          error: 'plan_limit_reached',
          reason: 'credits',
          state,
          upgradeUrl: '/settings/billing',
          ...(affordance ? { topUpUrl: affordance.topUpUrl } : {}),
        },
        { status: 402 }
      )
    }
    // ---- END credit gate ----

    // -------------------------------------------------------------------------
    // Parse multimodal input. Supports either FormData (multipart) or JSON.
    // -------------------------------------------------------------------------
    let instructionText = ''
    let audioFile: Blob | null = null
    const photoFiles: Blob[] = []
    // Tracks whether ANY raw input was supplied (even whitespace-only text). Drives
    // the 400 (nothing provided) vs 422 (provided but unusable after assembly) split.
    let hasRawInput = false

    const contentType = request.headers.get('content-type') ?? ''
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData()
      const text = form.get('instruction')
      if (typeof text === 'string') {
        instructionText = text.trim()
        if (text.length > 0) hasRawInput = true
      }

      const audio = form.get('audio')
      if (audio instanceof Blob && audio.size > 0) {
        if (!audio.type.startsWith('audio/')) {
          return NextResponse.json({ error: 'Invalid audio file type' }, { status: 400 })
        }
        audioFile = audio
      }

      const photos = form.getAll('photos')
      for (const photo of photos) {
        if (!(photo instanceof Blob)) continue
        if (photo.size === 0) continue
        if (!photo.type.startsWith('image/')) {
          return NextResponse.json({ error: 'Invalid photo file type' }, { status: 400 })
        }
        photoFiles.push(photo)
        if (photoFiles.length >= MAX_PHOTOS) break
      }
    } else {
      const body = await request.json().catch(() => null)
      if (typeof body?.instruction === 'string' && body.instruction.length > 0) {
        instructionText = body.instruction.trim()
        hasRawInput = true
      }
    }

    if (photoFiles.length > 0) {
      const allowed = await hasPlanCapability(companyId, 'jobPhotos').catch(() => null)
      if (allowed === null) return creditUnavailableResponse()
      if (!allowed) {
        return NextResponse.json({ error: 'New job photos require an eligible plan.', code: 'photo_plan_required' }, { status: 403 })
      }
    }
    if (audioFile || photoFiles.length > 0) hasRawInput = true

    if (!hasRawInput) {
      return NextResponse.json(
        { error: 'Provide an instruction, audio, or at least one photo.' },
        { status: 400 }
      )
    }

    // -------------------------------------------------------------------------
    // Fix (refine credit attribution): ONE stable attemptId for this whole
    // refine request (Whisper + Vision + Claude/Gemini) -- generated ONCE
    // here, BEFORE any paid call, mirroring the Inngest generate job's
    // attemptId lineage (lib/inngest/functions/generate-estimate.ts).
    // Threaded into ingestMultimodal's costContext below AND into the graph
    // state so every AI call this request makes lands in ai_cost_events
    // under the SAME attemptId + this company's id instead of a random id +
    // null companyId.
    // -------------------------------------------------------------------------
    const attemptId = randomUUID()
    const costContext = { attemptId, companyId, projectId: estimate.project_id }

    // -------------------------------------------------------------------------
    // SHARED multimodal ingestion (UNIFY-03): audio + photos + text flow through
    // the one transcription/vision implementation with Phase-99 fallbacks. No
    // storage round-trip — `transcribeAudioOR` accepts the Blob directly (the old
    // upload→download→delete dance had no retention purpose).
    // -------------------------------------------------------------------------
    const ingest = await ingestMultimodal({
      audio: audioFile ? [{ blob: audioFile, ext: extFromMime(audioFile.type) }] : [],
      photos: await Promise.all(
        photoFiles.map(async (f) => ({
          base64: Buffer.from(await f.arrayBuffer()).toString('base64'),
          mimeType: getImageMimeType(f),
        }))
      ),
      texts: instructionText ? [instructionText] : [],
      costContext,
    })

    // Assemble the single instruction string the refine node consumes — matching
    // today's "Voice note:" / "From new photo(s):" joins so the prompt content is
    // equivalent to the pre-Phase-101 inline assembly.
    const parts: string[] = []
    if (ingest.texts.length) parts.push(ingest.texts.join('\n\n'))
    if (ingest.transcripts.length) parts.push('Voice note: ' + ingest.transcripts.join('\n'))
    if (ingest.photoDescriptions.length)
      parts.push(
        'From new photo(s):\n' +
          ingest.photoDescriptions.map((d, i) => `Photo ${i + 1}: ${d}`).join('\n')
      )
    const instruction = parts.join('\n\n').trim()

    if (!instruction) {
      // Audio / photos already ran paid Whisper / Vision calls under this attemptId:
      // that spend is real even though no refine call follows, so it is debited.
      // Text-only input made no paid call.
      if (audioFile || photoFiles.length > 0) await debitRefineAttempt(companyId, attemptId)
      return NextResponse.json(
        { error: 'No usable instruction could be extracted from the input.' },
        { status: 422 }
      )
    }

    // Activity log — a refine was requested (best-effort, never fails the request).
    // The refine NEVER writes a recordings row: the instruction is a preview input,
    // not a job-site capture.
    try {
      await supabase.from('estimate_activity').insert({
        project_id: estimate.project_id,
        company_id: companyId,
        estimate_id: estimateId,
        event_type: 'refine_requested',
        metadata: { instruction: instruction.slice(0, 500), attempt_id: attemptId },
      })
    } catch (err) {
      console.warn('[refine] refine_requested activity failed (non-fatal):', err)
    }

    // -------------------------------------------------------------------------
    // Map the existing estimate (preview input) from the DB row. Currency, price
    // book, language + industry are resolved inside the refine node by companyId
    // (mirroring generate) — the route only supplies the existing structure.
    // -------------------------------------------------------------------------
    const existingEstimate: EstimateOutput = {
      suggested_project_name: estimate.summary ?? 'Estimate',
      suggested_client_name: null,
      summary: estimate.summary ?? '',
      notes: estimate.notes ?? undefined,
      timeline: estimate.timeline ?? undefined,
      payment_terms: estimate.payment_terms ?? undefined,
      warranty_terms: estimate.warranty_terms ?? undefined,
      sections: estimate.sections.map((section) => ({
        title: section.title,
        items: section.items.map((item) => ({
          description: item.description,
          quantity: item.quantity,
          unit: item.unit ?? undefined,
          unit_price: item.unit_price,
          minimum_price: item.minimum_price,
          price_source: (item.price_source ?? 'ai_estimate') as 'price_book' | 'ai_estimate' | 'researched' | 'company_history',
          // v4.11 advanced pricing — feed the current per-item tax/discount/cost/markup
          // state into the "Current Estimate" context the refine prompt sees (it is
          // told to "keep everything else unchanged"), same no-op-default cast pattern
          // as use-estimate-reducer.ts's initState. Without these the AI's echoed
          // response silently lost this state on every refinement, even for
          // untouched lines (the reducer replaces the whole sections tree).
          taxable: (item as { taxable?: boolean }).taxable ?? true,
          tax_category: (item as { tax_category?: 'labor' | 'materials' | 'other' | null }).tax_category ?? null,
          discount: (item as { discount?: number }).discount ?? 0,
          cost: (item as { cost?: number | null }).cost ?? null,
          markup_pct: (item as { markup_pct?: number | null }).markup_pct ?? null,
          // SEED-057 per-line AI metadata: carried so refine (and the merge that
          // follows) never drops it from lines the instruction does not touch.
          ...(item.confidence ? { confidence: item.confidence } : {}),
          ...(item.basis ? { basis: item.basis } : {}),
          ...(item.optional === true ? { optional: true } : {}),
        })),
      })) as EstimateSectionOutput[],
    }

    // -------------------------------------------------------------------------
    // Invoke the canonical refine sub-graph INLINE (passthrough runner default →
    // synchronous; NO Inngest, NO checkpointer). A failure routes through the
    // adapter's onError which re-throws a typed XtimatorError → caught by the
    // outer try/catch → asResponse maps it to { error, code } with the right status.
    // -------------------------------------------------------------------------
    const adapter = makeRefineAdapter({ companyId, supabase })
    const graph = buildRefineGraph(adapter)
    const result = await graph.invoke({
      companyId,
      projectId: estimate.project_id,
      channel: 'web',
      existingEstimate,
      instruction,
      // Fix (refine credit attribution): threaded so the refine node
      // (lib/estimate/graph/nodes/refine.ts) can build the SAME costContext
      // for its own OpenRouter/Gemini call.
      attemptId,
      // The estimate's own language drives the refine prompt (not the company default).
      estimateId,
      estimateLanguage: estimate.language,
      estimateCurrency: estimate.currency_code,
    })

    // Activity log — refinement proposed. Persistence (if any) happens via the
    // editor when the user clicks Save Draft.
    try {
      await supabase.from('estimate_activity').insert({
        project_id: estimate.project_id,
        company_id: companyId,
        estimate_id: estimateId,
        event_type: 'estimate_refine_proposed',
        metadata: {
          instruction,
          has_audio: !!audioFile,
          photo_count: photoFiles.length,
        },
      })
    } catch (err) {
      console.warn('[refine] estimate_refine_proposed activity failed (non-fatal):', err)
    }

    // Fix (refine credit attribution): debit the real spend of this attempt, ONLY after
    // a successful refine (a failed refine's partial spend is not billed, as in generate).
    // Every recordAICost call on this synchronous path is awaited, so every cost row for
    // the attemptId has committed by now.
    await debitRefineAttempt(companyId, attemptId)

    return NextResponse.json({
      success: true,
      refined: result.refined,
      instruction,
    })
  } catch (err) {
    // Every error path returns the consistent typed JSON envelope { error, code }
    // via asResponse — no opaque/bespoke 500. (HARD-04)
    return asResponse(err)
  }
}
