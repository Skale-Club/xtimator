/**
 * instrumentation.ts — Phase 97 (OBS-02)
 *
 * Shared OTel provider coexistence: Langfuse v5 + Sentry without global-registry collision.
 *
 * Pattern: Sentry.init with skipOpenTelemetrySetup:true → single NodeTracerProvider
 * hosts both LangfuseSpanProcessor and SentrySpanProcessor → provider.register().
 *
 * SentryContextManager is exported from @sentry/nextjs (verified).
 * SentrySpanProcessor / SentrySampler / SentryPropagator are from @sentry/opentelemetry.
 * NodeTracerProvider and Sentry's processor package are direct dependencies;
 * telemetry setup must not rely on incidental transitive package hoisting.
 *
 * Export: langfuseProcessor — lets Inngest step.run bodies call
 * `await langfuseProcessor?.forceFlush()` after graph.invoke to prevent lost spans
 * in serverless contexts where Node.js suspends before the buffer drains.
 *
 * SECURITY: No Langfuse key literals. Keys are read from process.env only.
 * NEVER commit LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, or LANGFUSE_BASEURL.
 */
import * as Sentry from '@sentry/nextjs'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { LangfuseSpanProcessor } from '@langfuse/otel'
import {
  SentrySpanProcessor,
  SentrySampler,
  SentryPropagator,
} from '@sentry/opentelemetry'
import {
  isUnreportableRootPageFormDataProbe,
  isUnreportableServerActionMismatch,
} from '@/lib/observability/sentry-filters'
import { validateProductionEnv } from '@/lib/observability/env-check'
import { maskLangfuseData } from '@/lib/observability/langfuse-mask'

/**
 * Exported so Inngest functions can call `await langfuseProcessor?.forceFlush()`
 * at the end of each step.run that invokes the estimate graph. Prevents lost spans
 * in serverless contexts (Pitfall 3 from Phase 97 research).
 */
export let langfuseProcessor: LangfuseSpanProcessor | null = null

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // 0. Pre-launch audit fix: fail fast (or at least fail LOUD) on missing
    //    production env vars at boot, instead of the first affected request
    //    silently misbehaving. See lib/observability/env-check.ts for the
    //    critical-vs-important tier split.
    validateProductionEnv()

    // 1. Init Sentry WITHOUT auto-OTel setup so Sentry does not grab the global
    //    OTel provider. We wire Sentry manually onto the shared provider below.
    const sentryClient = Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.NODE_ENV,
      // Pre-launch audit fix: server requests carry end-clients' PII
      // (names/addresses/phone) in bodies/headers; sendDefaultPii would
      // attach IPs/cookies/headers to every event by default. See the
      // matching client-side change in instrumentation-client.ts.
      sendDefaultPii: false,
      // SEED-058 §1: dev traced 100% of requests by default, shipping a span
      // tree per page load / AI call while coding. Off in dev unless opted in
      // (SENTRY_DEV_TRACES=1); error capture is unaffected.
      tracesSampleRate:
        process.env.NODE_ENV === 'production'
          ? 0.1
          : process.env.SENTRY_DEV_TRACES === '1'
            ? 1.0
            : 0,
      includeLocalVariables: true,
      enableLogs: true,
      skipOpenTelemetrySetup: true, // CRITICAL — prevents global-provider collision
      beforeSend(event) {
        // Invalid/stale Server Action IDs are untrusted request input, not an
        // application exception. deploymentId handles legitimate build skew;
        // this keeps scanner probes from reopening XTIMATOR-3.
        if (isUnreportableServerActionMismatch(event)) return null
        // Malformed multipart probes against the root page are the FormData
        // twin of the Server Action scanner traffic above (XTIMATOR-2).
        if (isUnreportableRootPageFormDataProbe(event)) return null
        return event
      },
    })

    // Isolated builds and local development can boot without an exporter.
    const langfuseEnabled = process.env.NODE_ENV === 'production' || process.env.LANGFUSE_DEV === '1'
    const publicKey = process.env.LANGFUSE_PUBLIC_KEY?.trim()
    const secretKey = process.env.LANGFUSE_SECRET_KEY?.trim()
    if (langfuseEnabled && publicKey && secretKey) {
      langfuseProcessor = new LangfuseSpanProcessor({
        publicKey,
        secretKey,
        baseUrl: process.env.LANGFUSE_BASEURL?.trim() || 'https://cloud.langfuse.com',
        mask: maskLangfuseData,
      })
    }

    // 3. Single shared provider hosting both processors — Langfuse first so
    //    LLM spans are exported even if Sentry's processor throws.
    const provider = new NodeTracerProvider({
      sampler: sentryClient ? new SentrySampler(sentryClient) : undefined,
      spanProcessors: [...(langfuseProcessor ? [langfuseProcessor] : []), new SentrySpanProcessor()],
    })

    // 4. Register the provider as the global OTel implementation.
    //    SentryContextManager is from @sentry/nextjs (not @sentry/opentelemetry).
    provider.register({
      propagator: new SentryPropagator(),
      contextManager: new Sentry.SentryContextManager(),
    })
  }

  // Edge runtime: use Sentry's edge config only. Langfuse OTel does not run
  // on the edge (Node.js OTel SDK is not edge-compatible).
  if (process.env.NEXT_RUNTIME === 'edge') {
    await import('./sentry.edge.config')
  }
}

// Automatically captures all unhandled server-side request errors.
export const onRequestError = Sentry.captureRequestError
