# Xtimator pre-launch readiness — 2026-11-30

**Recommendation: NO-GO for a broad public launch.** The published application is healthy at the infrastructure level, but the public demo is unavailable, the published dependency baseline is outdated, and isolated tests reproduce capture, retry and SMS-consent failures. Several recent corrections exist only in development. A clean complete acceptance run and real-provider/device evidence are still required on the selected release candidate.

This is an investigation, not release authorization. No runtime source, production configuration, customer records, billing settings or deployments were changed. Audit scripts, defect probes and evidence are under `docs/audits/prelaunch-2026-11-30/`.

## Scope and evidence standard

- Local `main`, local `dev` and `origin/main`: `1f4863dcb12ac547035295b14197fee9c4f15b4f`. Production health independently reports that exact SHA.
- Remote `dev`, verified through GitHub: `ce1a0fca35902eab479d9aaa977f21aa3f59757f`, 131 commits ahead of published main, with 271 changed files. The separate, unpublished UI Explorer worktree was left alone.
- Reviewed: auth/session and tenant boundaries, provider webhook verification, capture and recovery, estimation and credit gates, editor/save/share/PDF, signatures/payment/WhatsApp readiness records, schema/recovery requirements, CI/deploy, public browser entry, SEO, accessibility and dependencies.
- **Observed:** actual public HTTP/browser behavior. **Reproduced:** real application components/actions with synthetic media/provider/database boundaries. **Static:** a verified source path with a concrete reproduction, without a browser reproduction in this audit. **Unverified:** evidence still needed; not automatically an application defect.
- Read-only production HTTP checks and malformed webhook rejection were exercised. No real identity login, outbound message, live payment, paid AI evaluation, migration or production database write was performed.

## Findings that block release or advertised capabilities

### XTM-LAUNCH-01 · P1 · The public demo returns 503

**Observed repeatedly with HTTP and an isolated browser.** The homepage's actual **See Demo** link navigates to `https://xtimator.com/demo/entry` and displays `Service unavailable` (HTTP 503). This also creates a failed prefetch request in the homepage's browser console. The normal **Start** button does open the sign-in dialog with Google, phone and recovery controls.

Source: `app/demo/entry/route.ts:8`, `lib/demo/session.ts:54`, `lib/demo/config.ts:62`. Rejected/missing origin configuration can cause this response, but the exact runtime configuration cause was not read. Restore the configured isolated demo host/principal and verify entry plus read-only tenant isolation. Do not weaken its origin or permission guards.

Evidence: [HTTP probes](prelaunch-2026-11-30/public-probes.json), [browser screenshot](prelaunch-2026-11-30/demo-failure.png).

### XTM-LAUNCH-02 · P1 · The production revision still uses the old dependency baseline

**Registry audit plus pinned source/lock review.** `npm audit --omit=dev` reports **76 affected package entries: 3 critical, 21 high, 45 moderate, 7 low**. These are package entries, not 76 independently exploitable defects. Main pins Next 16.2.6 and locks sharp 0.34.5, Sentry 10.56.0, MCP SDK 1.29.0 and Zod 4.3.6. Official advisories include Next image processing RCE and Server Action denial of service. Exploitation was not attempted.

The exact prerequisites matter: the Sentry tunnel advisory requires webpack and an application route under the tunnel whose only authorization is middleware; default Turbopack builds are excluded. The SVG RCE advisory specifically concerns glibc-based Linux, whereas this Dockerfile uses Alpine. Those alerts must not be described as proven remote exploits here. Other findings still require the patched baseline and deployed-artifact inventory.

The **origin/dev** lock audit reports **32 entries: 0 critical, 6 high, 20 moderate, 6 low**, matching its dependency-readiness document. It uses Next 16.4.6, Sentry 10.78.0, MCP 1.32.2 and Zod 4.6.7. The six high package entries arise from the documented unused Firestore/gRPC chain and Inngest's nested Zod 3; the owner previously accepted those two residual chains. This audit does not reopen that decision without new reachability evidence. The remaining moderate/low alerts have not all received individual reachability analysis.

Release the reviewed upgraded baseline with regression evidence; retain a runtime dependency inventory of the actual Docker artifact because `npm install` can reconcile its tree during the build.

Evidence: [main audit](prelaunch-2026-11-30/npm-audit-production.json), [candidate audit](prelaunch-2026-11-30/npm-audit-candidate.json), [candidate dependency assessment](https://github.com/Skale-Club/xtimator/blob/ce1a0fca/docs/qa/DEPENDENCY-READINESS-2026-11-25.md). Primary references: [Next AVIF advisory](https://github.com/vercel/next.js/security/advisories/GHSA-2xp9-vwfh-vxw4), [Next SVG advisory](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw), [Sentry tunnel prerequisites](https://github.com/getsentry/sentry-javascript/security/advisories/GHSA-mchm-gjx6-7h55).

### XTM-LAUNCH-03 · P1 · Voice refinement remains on Saving

**Reproduced against the actual React capture component.** Open **Edit with AI**, record a valid take, then finish. `stopRecording` moves the stage from `idle` to `saving`, but `onstop`'s `keep-for-refine` branch only saves the blob and returns. The voice chip and **See changes** require `idle`; no refine request is submitted and the user sees the processing overlay.

Source: `components/capture/capture-recorder.tsx:691`, `:719`, `:1591`, `:1613`, `:1784`. Present in main and origin/dev. Keep the refined recording in an interactive review state after stopping; verify record/pause/discard/short/error paths.

### XTM-LAUNCH-04 · P1 · Typed scope is silently omitted when recording audio

**Reproduced against the actual component and dispatch boundary.** Type exclusions or quantities, then record a different spoken scope. The screen says **Goes with the recording: the typed text**, but the audio dispatch has no text and never calls text-recording persistence. Successful completion clears the draft. This can omit essential instructions from a seemingly successful estimate.

Source: `components/capture/capture-recorder.tsx:1280`, `:1386`, `:2295`, `:553`. Present in both refs. Persist and pass both inputs as one attempt before generation, then assert the generated/persisted scope contains both.

### XTM-LAUNCH-05 · P1 · Retry sees the previous terminal failure

**Reproduced with the actual Retry button and journal action in separate probes.** Retry uses the existing `attemptId` and a new request ID, but `getAttemptOutcome` reads the journal oldest first and returns any previous non-client failure before recognizing the newer started work. The replacement job may keep running after the UI reports failure again.

Source: `components/capture/capture-recorder.tsx:1762`; `lib/actions/attempt-outcome.ts:181`, `:231`. Present in both refs. Resolve the currently dispatched run within the attempt lineage, while preserving successful persistence and deduplication guarantees. Verify failed → retry → progress → exact new estimate.

### XTM-LAUNCH-06 · P1 · Share proceeds after a failed save

**Static, independently inspected.** Change a price in a stale tab, then select **Share** after another tab changes the estimate. `runSave` returns false for conflicts, validation errors and network failures, but `handleSend` ignores the boolean and opens the dialog using the persisted estimate. Copy link, PDF or delivery can therefore refer to old scope/prices while the editor displays unsaved edits.

Source: `components/workspace/estimate/estimate-editor.tsx:667`, `:675`, `:997`; `components/workspace/estimate/estimate-tab.tsx:373`. Present in both refs. Gate opening/delivery on a successful save of the current edit epoch; verify conflict and late-edit cases on editor width/page, share and PDF.

### XTM-LAUNCH-07 · P1 for SMS activation · A failed STOP update is acknowledged and cannot recover by replay

**Reproduced with the real Twilio route, a verified-at-boundary synthetic request and a database write failure.** The client suppression update returns an error, which the route ignores. It still inserts the inbound event and answers 200. A repeat of the same MessageSid short-circuits on that event, without retrying the failed suppression. The catch path also acknowledges failures with 200.

Source: `app/api/webhooks/twilio/route.ts:81`, `:119`, `:168`. Present in both refs. Twilio's own carrier-level opt-out is separate and may still block sends; this defect concerns Xtimator's lost consent state, not proof that a later SMS was delivered. Persist inbound events durably, acknowledge only after acceptance, and retry/atomically reconcile suppression before marking processed.

### XTM-LAUNCH-08 · P2 · A photo removed during upload remains a generation input

**Reproduced with the actual component and a deferred upload.** Remove the uploading thumbnail, then finish its upload. Removal has no saved photo ID to delete. The late result adds the photo to `uploadedPhotos` anyway; the invisible photo makes **Generate** available and is submitted for analysis. The generation service also loads persisted project photos.

Source: `components/capture/capture-recorder.tsx:1185`, `:1206`, `:2622`; `lib/services/generate-estimate.ts:174`. Present in both refs. Cancel/tombstone removed uploads and delete any late persisted row; verify no removed asset reaches the estimator or document.

### XTM-LAUNCH-09 · P2 · PDF ETag excludes live project and recipient data

**Static source path; helper collision checked with synthetic inputs.** The unsigned PDF renders live project/client identity, but its cache key contains estimate version, company, attached photos and build only. Rename a project, relink its client or correct the client's address without editing the estimate, then request the owner PDF with its old ETag: the route can answer 304 for a stale title or recipient.

Source: `lib/pdf/render-estimate-pdf.ts:119`, `:156`; `lib/pdf/pdf-cache-key.ts:57`; `app/api/estimates/[id]/pdf/route.ts:103`. Present in both refs. Include every mutable rendered identity input in the unsigned PDF cache key. Preserve immutable signed snapshots. Browser cache/download reproduction remains to be run.

### XTM-LAUNCH-10 · P1 content gate · Published legal pages still contain the contact placeholder

**Observed in the rendered public HTML.** Both `/privacy-policy` and `/terms-of-service` return 200 but instruct readers to contact **[your contact email]**. The privacy page directs access/correction/deletion requests to that missing address. The text matches the original seeded content in `supabase/migrations/20260526000004_legal_pages.sql:19`, `:25`, rendered by the current legal page components. The previous 404 finding is closed; the content-completion gate remains open.

Replace the placeholder through the existing legal-content administration with an actual monitored contact and review the published text against the product's current identity/data flows. No legal-compliance opinion or edit was made in this audit. [Content smoke evidence](prelaunch-2026-11-30/legal-smoke.json).

## Existing production defects already corrected in origin/dev

These are **release gaps**, not new implementation work. Their earlier browser evidence and fixes are in the candidate QA record; this audit inspected both source revisions.

| Published behavior | Candidate correction |
| --- | --- |
| Password-protected canonical/friendly share pages pass an unserializable inline callback from a Server Component to a client provider | `8f1b4295`; `app/estimate/[token]/page.tsx:76` and friendly route |
| Dedicated text/photo generation can navigate before the exact attempt's new estimate is persisted | `4f7b4d6b`; `components/projects/text-describe.tsx:72`, `photos-input.tsx:69` |
| Replacing a money input can corrupt a value because focus rewrites its contents and selection | `5c691401`; `components/ui/money-input.tsx:80` |
| Viewport limits zoom to 1; primary blue fails normal-text contrast | Candidate removes `maximumScale: 1` and adjusts primary color |

The candidate also requires migration `20261124160000_pipeline_attempts_error_search.sql` before deploying code that searches the new admin event columns. Its production application was not verified in this task.

## Verification results

| Area | Evidence and result |
| --- | --- |
| Current production readiness | HTTP 200, `ok:true`, DB/storage/auth all `ok`, exact `1f4863dc` SHA |
| Scheduled jobs | `/api/health/crons` HTTP 200, both cleanup heartbeats fresh at check time |
| Main CI and deploy | Exact SHA [Test 45377385832](https://github.com/Skale-Club/xtimator/actions/runs/45377385832) and [Build/Deploy 45380612018](https://github.com/Skale-Club/xtimator/actions/runs/45380612018) successful; two 1,034-file CI passes; deploy log confirms Inngest sync HTTP 200 |
| Secrets scan | [gitleaks 45377385594](https://github.com/Skale-Club/xtimator/actions/runs/45377385594) successful on published SHA |
| Scoped local application types | `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.ci.json` passed |
| Fresh local unit/eval regression | 1,035 collected files, 10,879 passed / 1 failed / 7 skipped / 5 TODO in 999.9 s. The failed JPEG-over-loopback control repeated 18/19 inside the sandbox and passed 19/19 outside it. This isolates an environment-sensitive failure; the initial full run remains recorded as exit 1, not relabeled green |
| Independent defect probes | Six assertions passed, reproducing five defects plus the retry dispatch linkage. A passing defect probe confirms broken behavior; it does not pass the product |
| Webhook rejection | Stripe 400; WhatsApp, Twilio, Telegram and Inngest 401, for both missing and forged signatures (10/10). Valid provider delivery and production side-effect logs not checked |
| Auth entry and anonymous gates | Start opens Google/phone/recovery UI; dashboard and admin redirect anonymous users; no login was completed |
| Public documents/SEO | Correct Terms and Privacy routes both 200 but retain the contact placeholder; robots/sitemap/canonicals/OG/JSON-LD checks pass. Smoke fails homepage cache directive: `private, no-store` |
| Browser limitations | Windows UI tool failed access; isolated agent-browser headless session confirmed Start and Demo, then closed. No authenticated browser journey in this audit |

### Inbound verification inventory

| Endpoint | Verification before business use | Secret source and fail-closed behavior | Replay/recovery assessment | Production invalid probes |
| --- | --- | --- | --- | --- |
| `/api/webhooks/stripe` | Raw text → official Stripe `constructEvent` | Platform/Connect environment signing secrets; none valid → reject | Durable verified-event inbox/processing; valid provider callback not exercised here | Missing/forged: 400/400 |
| `/api/webhooks/whatsapp` | Raw text → HMAC-SHA256, constant-time compare | Meta app secret; empty secret rejects | Durable ingress before ACK; later actor/session guards reviewed in prior release | 401/401 |
| `/api/webhooks/twilio` | Raw form → canonical public URL and sorted form HMAC-SHA1 | Encrypted integration config; missing token rejects | MessageSid lookup; non-atomic mutation/ACK loses STOP on write failure (XTM-LAUNCH-07) | 401/401 |
| `/api/blog/telegram/webhook` | Constant-time registered secret token check before parsing callback | `telegram_settings.webhook_secret`; absent/disabled rejects | Status-based best-effort duplicate handling; no complete durable delivery proof here | 401/401 |
| `/api/inngest` | SDK request signing in cloud mode | SDK signing configuration; unsigned GET and POST rejected | SDK/job replay controls; historical deploy sync verified, no valid callback invoked here | 401/401 |

The configuration lookup needed to retrieve a verifier secret precedes verification in some handlers; business mutation follows it. An invalid-signature rejection does not establish that a valid secret is configured or that a real provider event succeeds. HTTPS, HSTS, nosniff, frame, referrer and permission headers were observed. CSP remains report-only, not enforced. Stripe Connect callback source also verifies session/owner/company switches and a signed, cookie-bound single-use state.

### Candidate acceptance results

The candidate manifest maps 89 product page sources to 62 scenarios/184 browser cases. Mapping does not establish every interaction or API branch. Tests use a compiled application, the development database and synthetic providers. Chromium, emulated iPhone WebKit and emulated Android Chromium are separate profiles, not physical devices.

The downloaded [complete run 46024417833](https://github.com/Skale-Club/xtimator/actions/runs/46024417833) on `0a32a749` reports **181 expected / 3 unexpected / 0 skipped / 0 flaky**, in about 57 minutes. Failures: CAPTURE-PIPELINE on mobile Safari and mobile Chrome, and PHOTOS-GENERATE on Chromium. The subsequent [focused run 46036843442](https://github.com/Skale-Club/xtimator/actions/runs/46036843442) on `51cf34db` reports **12/12 passed**, in 6.25 minutes; its execution coverage gate still fails because the other required scenarios were not run. Earlier complete 160/160 passes do not replace a complete 184-case pass on the final candidate.

[Regression/compilation run 46024435171](https://github.com/Skale-Club/xtimator/actions/runs/46024435171) is green on `0a32a749`; the later candidate delta is harness/tests/docs. Still run exact-candidate required CI and complete acceptance after corrections. No new workflow was dispatched by this audit.

### Public mobile Lighthouse laboratory measurements

| Page | Performance | Accessibility | Best practices | SEO | LCP | TBT | CLS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Home | 72 | 90 | 92 | 92 | 7.3 s | 160 ms | 0 |
| Login | 75 | 92 | 96 | 58 | 6.0 s | 180 ms | 0 |
| General contractors | 93 | 91 | 96 | 92 | 3.0 s | 110 ms | 0 |

These final default mobile lab runs were repeated after the regression suite ended. The initial concurrent run measured home performance 63/LCP 9.7 s and login 68/LCP 5.9 s; its reports are preserved in `lighthouse-initial/`. Local machine and network conditions still influence laboratory results. Neither run establishes field Core Web Vitals or INP. Login is intentionally excluded from indexing, so its SEO score is not a launch defect. All final reports and the corrected wrapper completed successfully. The initial wrapper had thrown during Chrome cleanup after writing all three reports; the independent browser session was also closed.

Concrete findings: zoom restriction, primary CTA/cookie-button contrast 4.36:1, footer text contrast 3.38:1, footer heading hierarchy, and a generic privacy link. Home image delivery estimates about 1.4 MiB savings; its hero is delivered at much larger dimensions than displayed. Review responsive image sizes, animation/render delay and unused JS, then rerun on a quiet machine and real mobile network. The candidate fixes zoom and primary blue; remaining issues need retesting.

## Open evidence and operational risks

| Gate | Required closure |
| --- | --- |
| Live AI quality, latency and true cost | Complete the approved synthetic/live evaluation safely, then real-input capture → generation → persisted editor/share/PDF; reconcile provider spend and retries before credits/prices/enforcement. Existing owner gate XTM-PRELAUNCH-01 remains open. GitHub secret-name inventory confirms the dedicated `OPENROUTER_API_KEY_EVAL` key is still absent; no paid run was started |
| Physical mobile capture/PWA | iPhone Safari and Android Chrome: permissions, interruption/background/reload recovery, camera formats, uploads and send within the five-minute product target |
| Identity | Real new/existing Google accounts, linking, session revocation and recovery on the final candidate; historical account login alone is insufficient |
| Delivery and digital signatures | Controlled real email/SMS receipt and opt-out, signed-PDF receipts, physical-phone signature and stale-content checks. Existing receipt/provider acceptance is still pending |
| WhatsApp activation | Approved exact template bindings, number/display destination, verified senders, consent/welcome flow and real Meta inbound/outbound acceptance. Keep unready channels disabled |
| Payments | Real provider-signed callback delivery through the published HTTP endpoint and billing UI. Prior Stripe TEST 7/7 is valuable but distinct; Connect remains disabled until its account/webhook readiness passes |
| Production schema/RLS/recovery | Current migration parity, tenant/integrity aggregates, grants and RLS audit on the actual Coolify database were not accessed. Health is not a schema/security audit |
| Backups | Runbook `docs/runbooks/db-to-coolify.md:316` still lists off-site R2 backups and a restore drill as open. No current off-site schedule, latest successful artifact or restore evidence was independently available. Verify before launch; do not infer that no backup exists |
| Upload resource limits | `lib/storage/upload-limits.ts` explicitly makes the 100 MiB audio limit advisory. `upload-ticket/route.ts:117` accepts an omitted/declared size, but does not pass it into the minted signature. Verify a hard provider/server byte limit and compatibility with real mobile upload before treating this as abuse protection; no oversized production upload was attempted |
| Accessible operation | Automated results do not replace keyboard and screen-reader checks on the final build; complete the declared mandatory capability evidence |

Additional deploy concerns, verified in both refs: the rollout/sync steps succeed when `COOLIFY_TOKEN` is absent; readiness polling matches the SHA but not HTTP status/`ok`; mutable `latest` deployment has no workflow concurrency lock; gitleaks is a separate workflow rather than an explicit deploy dependency. A green workflow can therefore be weaker than a successful healthy rollout. This audit's direct health and historical sync checks passed for the currently running release. Improve the gate before relying on it for launch approval.

## Recommended completion order

1. Correct the reproduced capture/retry defects, failed-save sharing and durable SMS suppression; test the unsigned PDF cache and photo cancellation. Restore Demo entry and complete the legal contact content.
2. Select one release candidate containing the already-reviewed dependency/security and UI fixes. Verify required schema and backup/restore evidence before release.
3. Obtain a clean exact-candidate unit/eval/build result and the complete 184-case browser matrix. Do not combine older full and newer focused runs into a fictitious full pass.
4. Close live cost/identity/device/delivery/payment capabilities for the features being advertised. Keep optional integrations unavailable until their own acceptance passes.
5. Perform an owner-authorized release, require exact SHA plus HTTP 200/`ok:true`, confirm Inngest registration, and smoke the public demo and a controlled estimate across editor width/page, public share and PDF.

## Reproduction commands and artifacts

```powershell
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.ci.json
node node_modules/vitest/vitest.mjs run tests/unit tests/eval --maxWorkers=4 --reporter=json --outputFile=docs/audits/prelaunch-2026-11-30/vitest.json
node docs/audits/prelaunch-2026-11-30/probes/run.mjs
node docs/audits/prelaunch-2026-11-30/public-probes.mjs
node scripts/seo-smoke.mjs https://xtimator.com
node docs/audits/prelaunch-2026-11-30/lighthouse.mjs
npm audit --omit=dev --json
```

[Defect probe evidence](prelaunch-2026-11-30/probes/validation.json) · [Regression summary](prelaunch-2026-11-30/vitest-summary.json) · [PDF rerun outside sandbox](prelaunch-2026-11-30/pdf-rerun.json) · [PDF rerun inside sandbox](prelaunch-2026-11-30/pdf-sandbox-rerun.json) · [Lighthouse summary](prelaunch-2026-11-30/lighthouse-summary.json) · [Public probes](prelaunch-2026-11-30/public-probes.json) · [Main CI](prelaunch-2026-11-30/ci-main.json) · [Candidate CI](prelaunch-2026-11-30/ci-candidate.json) · [Deploy metadata](prelaunch-2026-11-30/deploy-main.json).

Models: session orchestrator performed security, production checks, evidence validation and final assessment; `gpt-6.2-sol` performed two scoped source/coverage reviews and initial isolated functional probes. All delegated findings above were checked against source; the orchestrator independently reran the probes and added the SMS failure probe.

Journal: [XTM-136 — Audit pre-launch readiness and reproduce release blockers](https://app.notion.com/p/428b7a6861218147971dd56b684bc56a). The entry and affected Current State were read back after writing.

Timing: initial estimate 09:05 America/New_York (~40 minutes from 08:24); audit completed around 08:50 (~26 minutes). Full unit/eval took 999.9 s (~16.7 minutes); each isolated 19-case PDF rerun took about 10 s, the combined six defect probes about 7 s, and each three-page Lighthouse pass about 50 s.
