// lib/ai/providers/openrouter.ts
//
// OpenRouter adapter — single API key, hundreds of models from many vendors
// behind one OpenAI-API-compatible endpoint. We use plain fetch (no SDK) to
// avoid adding the openai npm dep just for the chat-completions call shape.
//
// Constructor takes the model id at runtime so a single adapter class can
// power both the platform-default OpenRouter selection AND per-company
// overrides (see lib/ai/index.ts).
import { randomUUID } from 'node:crypto'
import type { AIProvider } from '../provider.interface'
import type { EstimateInput, EstimateOutput, RefineEstimateInput } from '../types'
import { getIntegrationKey } from '@/lib/platform-config'
import { buildSystemPromptParts, buildUserContent, buildRefineUserContent } from '../prompt-builder'
import { normalizeOutput, appendRetryHint } from '../normalize'
import { shapeEstimateToolSchema, type EstimateToolFlags } from '../tool-schema'
import { DIGITAL_MARKETING_INDUSTRY, isProfessionalServicesIndustry } from '../playbooks'
import {
  ESTIMATE_V2_ITEM_PROPERTIES,
  ESTIMATE_V2_SECTION_PROPERTIES,
  ESTIMATE_V2_TOP_PROPERTIES,
  ESTIMATE_V2_UNIT_PROPERTY,
} from '../tool-schema-v2'
import { InvalidEstimateOutputError, NoToolCallError, TruncatedOutputError } from '../with-fallback'
import { toRefineEstimateInput } from './refine-input'
import { langfuseClient } from '@/lib/observability/langfuse'
import { recordAICost } from '@/lib/billing/record-ai-cost'
// AIREL-01: the estimate call's overall budget (300s) lives in openrouter-client.ts,
// next to the 120s chat budget — see its comment for the AbortSignal.timeout rationale.
import { ESTIMATE_CALL_TIMEOUT_MS } from '../openrouter-client'
import { draftProgressFromArguments, readChatCompletionStream } from './openrouter-stream'

/** How often the partial tool-call JSON is re-scanned for draft progress. */
const DRAFT_PROGRESS_INTERVAL_MS = 750

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

// AIREL-03: exported so the parity test (tests/unit/ai/tool-schema-fields.test.ts)
// can statically import this object and lock its shape against drift from the
// zod schema (lib/ai/schema.ts).
export const estimateToolSchema = {
  type: 'object' as const,
  required: ['summary', 'sections', 'suggested_project_name', 'detected_trade'],
  properties: {
    suggested_project_name: {
      type: 'string',
      description:
        'A short, professional project name in 2-5 words derived from the work scope and client. Examples: "Smith Bathroom Remodel", "Garcia Driveway Repaving", "Patel Kitchen Reno". Avoid generic words like "Project" or "Estimate".',
    },
    detected_trade: {
      type: 'string',
      description:
        "The trade/category of the REQUESTED work itself (e.g. cleaning, electrical, plumbing, landscaping), inferred from the request content — independent of the company's configured industry.",
    },
    suggested_client_name: {
      type: 'string',
      description:
        'The customer/homeowner/business name explicitly mentioned in the transcript, description, or photo analysis. Return an empty string or omit when no clear client name is present. Do not infer from generic project titles or addresses.',
    },
    summary: { type: 'string', description: 'Brief summary of the work scope' },
    notes: { type: 'string', description: 'Additional notes or assumptions' },
    timeline: { type: 'string', description: 'Estimated timeline for completion' },
    payment_terms: { type: 'string', description: 'Payment terms' },
    warranty_terms: { type: 'string', description: 'Warranty information' },
    // SEED-057: assumptions / exclusions / open_questions / scope_confidence.
    ...ESTIMATE_V2_TOP_PROPERTIES,
    sections: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'items'],
        properties: {
          title: { type: 'string' },
          ...ESTIMATE_V2_SECTION_PROPERTIES,
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['description', 'quantity', 'unit_price', 'price_source'],
              properties: {
                description: { type: 'string' },
                quantity: { type: 'number' },
                unit: ESTIMATE_V2_UNIT_PROPERTY,
                unit_price: { type: 'number' },
                price_source: {
                  type: 'string',
                  enum: ['price_book', 'ai_estimate'],
                  description:
                    "'price_book' if this price came from the company's price book entry. 'ai_estimate' if you estimated it from market rates.",
                },
                // AIREL-03: the four pricing fields the OpenRouter schema was
                // missing — the zod schema (lib/ai/schema.ts) already carried
                // them. All OPTIONAL (see required[] below — deliberately NOT added
                // there) and classification-only: the AI labels/suggests, the
                // server always computes the trusted numbers (ENG-01 — no AI
                // calculator).
                taxable: {
                  type: 'boolean',
                  description: 'true if this line item is taxable (default true if omitted).',
                },
                tax_category: {
                  type: 'string',
                  enum: ['labor', 'materials', 'other'],
                  description:
                    'Classify the work: "labor" for labor/service lines, "materials" for physical goods, "other" otherwise. Classification only — do NOT compute any tax.',
                },
                cost: {
                  type: 'number',
                  description:
                    'Optional per-unit COST (your cost basis). Provide cost + markup_pct INSTEAD of unit_price and the server computes the price. Do NOT compute the marked-up price yourself.',
                },
                markup_pct: {
                  type: 'number',
                  description:
                    'Optional markup percent applied to cost (e.g. 20 = 20%). The server computes unit_price = cost × (1 + markup_pct/100).',
                },
                // SEED-057: per-line confidence / basis / optional.
                ...ESTIMATE_V2_ITEM_PROPERTIES,
              },
            },
          },
        },
      },
    },
  },
}

/**
 * SEED-056 Phase C: the tool definition for one call. `estimateToolSchema` above
 * is the FULL schema (refine mode, parity test); generate mode drops the fields
 * the model must not author (payment / warranty always; timeline / notes unless
 * the company turned that block on). See lib/ai/tool-schema.ts.
 */
export function buildEstimateToolSchema(flags: EstimateToolFlags, industry?: string | null): typeof estimateToolSchema {
  const schema = shapeEstimateToolSchema(estimateToolSchema, flags)
  if (!isProfessionalServicesIndustry(industry)) return schema
  return {
    ...schema,
    properties: {
      ...schema.properties,
      suggested_project_name: {
        type: 'string',
        description: 'A 2-5 word project name based on the client and requested deliverable, e.g. "Northside Website Refresh".',
      },
      detected_trade: {
        type: 'string',
        description: `Return "${DIGITAL_MARKETING_INDUSTRY}" for the digital services being delivered.`,
      },
    },
  }
}

type OpenRouterChatResponse = {
  choices?: Array<{
    message?: {
      content?: string | null
      tool_calls?: Array<{
        function?: { name?: string; arguments?: string }
      }>
    }
    // AIREL-02: 'length' means the model's response was cut off by max_tokens
    // — read so a truncated generation is typed (TruncatedOutputError) instead
    // of masquerading as a generic parse failure.
    finish_reason?: string
  }>
  error?: { message?: string }
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    // Phase 110 (COST-01): real USD cost, returned automatically on every
    // response (OpenRouter credits are 1:1 USD). No request flag needed.
    cost?: number
    cost_details?: { upstream_inference_cost?: number | null }
    // Phase 4a: prompt-cache accounting. OpenRouter normalises Anthropic's cache
    // counters into prompt_tokens_details; the raw Anthropic names are read too
    // in case they are forwarded. Observability only, never billing.
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
}

type SystemTextPart = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }

/**
 * Phase 4a: the system message content. Without a cache prefix it is the plain
 * string (unchanged). With one it is the documented OpenRouter/Anthropic shape
 * for prompt caching: an array of `{ type: 'text', text, cache_control }` parts,
 * with `cache_control: { type: 'ephemeral' }` on exactly ONE part, the last
 * static one. Everything after it (the dynamic sections) is a second, uncached part.
 */
export function systemMessageContent(
  system: string,
  cachePrefix: string | null | undefined
): string | SystemTextPart[] {
  if (!cachePrefix || !system.startsWith(cachePrefix)) return system
  const rest = system.slice(cachePrefix.length).replace(/^\n\n/, '')
  const parts: SystemTextPart[] = [
    { type: 'text', text: cachePrefix, cache_control: { type: 'ephemeral' } },
  ]
  if (rest) parts.push({ type: 'text', text: rest })
  return parts
}

/** Text the refine price-book subset is chosen from: the instruction + current line descriptions. */
function refineSourceText(input: RefineEstimateInput): string {
  const lines = (input.existingEstimate.sections ?? []).flatMap((s) =>
    (s.items ?? []).map((i) => i.description)
  )
  return [input.instruction, ...lines].join('\n')
}

/** Langfuse generation metadata for prompt-cache usage; empty when nothing to report. */
export function cacheMetadata(
  usage: OpenRouterChatResponse['usage'],
  cacheRequested: boolean
): { metadata?: Record<string, unknown> } {
  const cachedTokens =
    usage?.prompt_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens
  const cacheWriteTokens =
    usage?.prompt_tokens_details?.cache_write_tokens ?? usage?.cache_creation_input_tokens
  if (!cacheRequested && cachedTokens === undefined && cacheWriteTokens === undefined) return {}
  return {
    metadata: {
      promptCacheRequested: cacheRequested,
      ...(cachedTokens !== undefined ? { cachedTokens } : {}),
      ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    },
  }
}

export class OpenRouterAdapter implements AIProvider {
  /**
   * @param apiKeyOverride Billing v2 BYOK: the company's OWN OpenRouter key
   *   (decrypted upstream in getAIProvider). When present it replaces the
   *   platform key for every call this adapter makes — the company pays its own
   *   AI bill, and the credit ledger skips debits for it. NEVER logged.
   */
  constructor(
    private readonly model: string,
    private readonly apiKeyOverride?: string
  ) {
    if (!model) throw new Error('OpenRouter model is required')
  }

  async generateEstimate(input: EstimateInput): Promise<EstimateOutput> {
    const user = appendRetryHint(buildUserContent(input), input.retryHint)
    // 260927: stream only when someone is listening for progress. Re-scanning
    // the growing JSON on every token would be wasted work, so it is throttled;
    // the next pipeline phase reports the final counts anyway.
    const onDraftProgress = input.onDraftProgress
    let lastScanAt = 0
    const onToolArguments = onDraftProgress
      ? (argumentsSoFar: string) => {
          const now = Date.now()
          if (now - lastScanAt < DRAFT_PROGRESS_INTERVAL_MS) return
          lastScanAt = now
          onDraftProgress(draftProgressFromArguments(argumentsSoFar))
        }
      : undefined
    const systemParts = buildSystemPromptParts(input)
    const raw = await this.callTool({
      system: systemParts.prompt,
      systemCachePrefix: systemParts.staticPrefix,
      user,
      operationName: 'generate_estimate',
      industry: input.industry,
      costContext: input.costContext,
      onToolArguments,
      toolFlags: { mode: 'generate', aiBlocks: input.aiBlocks },
    })
    const r = normalizeOutput(raw)
    if (!r.ok) throw new InvalidEstimateOutputError(r.error)
    return r.value
  }

  async refineEstimate(input: RefineEstimateInput): Promise<EstimateOutput> {
    // HARD-02/UNIFY-02: refine reuses the SHARED prompt builder — no bespoke
    // prompt. Gains the language, price-book, Additional-Instructions, Security,
    // and sanitizeField blocks for free; the instruction is escaped + tagged.
    const refineInput = toRefineEstimateInput(input)
    // Phase 4a: refine's input carries no transcripts, so the instruction and the
    // current estimate's lines are the text the price-book subset is picked from.
    const systemParts = buildSystemPromptParts(refineInput, {
      mode: 'refine',
      sourceText: refineSourceText(input),
    })
    const user = appendRetryHint(
      buildRefineUserContent(refineInput, input.existingEstimate, input.instruction),
      input.retryHint
    )

    // Fix (refine credit attribution): RefineEstimateInput now carries the SAME
    // costContext shape as EstimateInput — threaded from the route via the graph
    // state so this call's real cost is attributed to the requesting company's
    // own attemptId instead of a random id + null companyId.
    const raw = await this.callTool({
      system: systemParts.prompt,
      systemCachePrefix: systemParts.staticPrefix,
      user,
      operationName: 'refine_estimate',
      industry: refineInput.industry,
      costContext: input.costContext,
      toolFlags: { mode: 'refine' },
    })
    const r = normalizeOutput(raw)
    if (!r.ok) throw new InvalidEstimateOutputError(r.error)
    return r.value
  }

  private async callTool(args: {
    system: string
    /**
     * Phase 4a (ESTIMATOR_PROMPT_CACHE): the static, input-independent prefix of
     * `system`. When set, the system message is sent as content parts with
     * cache_control on the prefix part. null/absent = plain string, as before.
     */
    systemCachePrefix?: string | null
    user: string
    operationName?: string
    industry?: string | null
    // Phase 110 (COST-01): non-LLM correlation context for cost capture. Absent
    // on the refine path (and pre-110 callers) → cost still recorded with null ids.
    costContext?: {
      attemptId?: string | null
      companyId?: string | null
      projectId?: string | null
      extraCostUsd?: number | null
    }
    /**
     * 260927: when set, the request is STREAMED and this receives the growing
     * tool-call argument text. The assembled response then runs through the
     * exact same checks as a buffered one.
     */
    onToolArguments?: (argumentsSoFar: string) => void
    /** Which document-block fields the tool exposes (SEED-056). */
    toolFlags: EstimateToolFlags
  }): Promise<Record<string, unknown>> {
    // BYOK: the per-company key override wins; otherwise the platform key.
    const apiKey = this.apiKeyOverride ?? (await getIntegrationKey('openrouter'))
    if (!apiKey) throw new Error('OpenRouter API key not configured')

    const startTime = new Date()
    const operationName = args.operationName ?? 'generate_estimate'

    const body = {
      model: this.model,
      // AIREL-02: 4096 was tight — a rich 40-50-item estimate needs roughly
      // 2,900-4,400 output tokens, leaving little headroom before a silent
      // truncation. Raised to 8192, then 16384 (SEED-057: basis + assumptions grow the output), the ceiling for the single OpenRouter estimate call.
      max_tokens: 16384,
      messages: [
        { role: 'system', content: systemMessageContent(args.system, args.systemCachePrefix) },
        { role: 'user', content: `${args.user}\n\nRespond only by calling the create_estimate tool.` },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'create_estimate',
            description: 'Create a structured estimate with sections and line items',
            parameters: buildEstimateToolSchema(args.toolFlags, args.industry),
          },
        },
      ],
      // Claude 5.5 models (Sonnet 5.5 / Haiku 5.5) reject a forced tool_choice
      // ("type tool and any are not supported for this model", HTTP 400) and any
      // non-default temperature. So: tool_choice 'auto' + an explicit instruction to
      // call create_estimate; a reply without the tool call is handled by the guards below.
      tool_choice: 'auto',
      // COST-01: ask OpenRouter to include the real upstream USD cost in the
      // response `usage` block. Without this, `usage.cost` is often absent and
      // credit debiting has nothing to charge against.
      usage: { include: true },
      ...(args.onToolArguments ? { stream: true } : {}),
    }

    // Streamed calls add a per-chunk inactivity timeout (readChatCompletionStream)
    // that aborts this controller; combined with the overall timeout below.
    const streamAbort = new AbortController()
    const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        // OpenRouter recommends these for attribution/analytics — they don't
        // affect routing but show in the admin dashboard. Safe to omit.
        'HTTP-Referer': 'https://xtimator.com',
        'X-Title': 'Xtimator',
      },
      body: JSON.stringify(body),
      // AIREL-01: the ONLY unbounded fetch on the primary generation path — a
      // hung socket previously never threw, so the failure was never surfaced and
      // the Inngest step stayed pinned indefinitely.
      // Bumped to ESTIMATE_CALL_TIMEOUT_MS: 120s cut off long streamed generations.
      signal: AbortSignal.any([
        AbortSignal.timeout(ESTIMATE_CALL_TIMEOUT_MS),
        streamAbort.signal,
      ]),
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(
        `OpenRouter request failed (${res.status}): ${errText.slice(0, 500)}`
      )
    }

    const json: OpenRouterChatResponse =
      args.onToolArguments && res.body
        ? await readChatCompletionStream(res.body, args.onToolArguments, {
            onStall: () => streamAbort.abort(),
          })
        : ((await res.json()) as OpenRouterChatResponse)
    if (json.error?.message) {
      throw new Error(`OpenRouter error: ${json.error.message}`)
    }

    const choice = json.choices?.[0]
    const toolCall = choice?.message?.tool_calls?.find(
      (t) => t.function?.name === 'create_estimate'
    )
    const argsJson = toolCall?.function?.arguments

    // AIREL-02: check finish_reason BEFORE the !argsJson guard below. A
    // truncation early enough that no tool-call arguments exist at all is
    // STILL typed as truncation (not the generic "did not return a
    // structured estimate" error) — and a truncation that lands on
    // byte-for-byte VALID JSON is ALSO typed as truncation here, so a silent
    // partial estimate can never parse through as if it were complete.
    // Record the (real, paid-for) cost BEFORE any of the failure throws below, so
    // a truncated / empty / malformed response is not silently lost. Exactly once
    // per call: the success path reuses this same recording.
    // AWAIT (not `void`): see the note on the original success-path recording —
    // a floating promise can be dropped when the Inngest step suspends.
    // SEED-057 C: plan_scope's spend rides on THIS row (one row per attempt + operation).
    const draftCostUsd = json.usage?.cost ?? null
    const realCostUsd =
      draftCostUsd === null ? null : draftCostUsd + (args.costContext?.extraCostUsd ?? 0)
    await recordAICost({
      attemptId: args.costContext?.attemptId ?? randomUUID(),
      operationType: 'estimate',
      provider: 'openrouter',
      model: this.model,
      realCostUsd,
      companyId: args.costContext?.companyId ?? null,
      projectId: args.costContext?.projectId ?? null,
    })

    if (choice?.finish_reason === 'length') {
      throw new TruncatedOutputError(operationName)
    }

    if (!argsJson) {
      throw new NoToolCallError(this.model)
    }

    try {
      const parsed = JSON.parse(argsJson) as Record<string, unknown>
      try {
        const gen = langfuseClient.generation({
          name: operationName,
          model: this.model,
          input: body.messages,
          startTime,
          usage: {
            input: json.usage?.prompt_tokens,
            output: json.usage?.completion_tokens,
          },
          ...cacheMetadata(json.usage, Boolean(args.systemCachePrefix)),
        })
        gen.end({ output: parsed, endTime: new Date() })
        await langfuseClient.flushAsync()
      } catch (err) {
        console.warn('[langfuse] generation trace failed:', err)
      }
      return parsed
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new Error('OpenRouter returned malformed tool-call arguments')
      }
      throw err
    }
  }
}
