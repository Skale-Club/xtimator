# Pre-launch correction candidate — 2026-11-30

Status: local correction candidate verified; production rollout and public
launch remain pending the approval and acceptance steps below. No release was
performed.

The candidate is `codex/prelaunch-fixes`, based on `origin/dev` at
`ce1a0fca35902eab479d9aaa977f21aa3f59757f`. It includes the previously reviewed
dependency and UI fixes that are absent from published main. The original audit
is recorded in [XTM-136](https://app.notion.com/p/428b7a6861218147971dd56b684bc56a).
That development baseline is 131 commits ahead of published main. The proposed
release therefore includes those development commits and this task's corrections.
The unrelated UI Explorer worktree was not included or changed. The frozen
runtime candidate is `4d50cd1a52a020046f79ba3d9b3823736a122414`; earlier local
correction commits are `e60b56d0`, `1fce129b` and `fe3456de`. No branch was pushed
or merged.

## Corrections

| Audit item | Candidate behavior |
| --- | --- |
| Voice refinement | Stopping a voice edit returns to an interactive review state. |
| Typed scope with audio | Scope and language survive dispatch, lost replies and IndexedDB recovery; the text is persisted before the single audio-to-estimate chain. |
| Retry | Attempt lineage stays stable, dispatches are separately correlated, and stale outcomes cannot resolve a newer dispatch. Saved sources and queue IDs are reused when acceptance is uncertain. |
| Saved estimate with accounting failure | Accounting keeps its original retry/order rules. Durable result attribution survives journal loss; unfinished post-generation work remains explicit. An attributed draft alone is never treated as completed. |
| Interrupted request recovery | Pending audio is bound to its original company/project. The wizard reopens that project before the new-draft billing gate. Accepted recording rows survive lost replies and depleted credits; genuinely fresh work retains its gates. |
| Uncertain watchdog result | Check status reattaches to the same request. It does not fabricate a new started row or another paid job. Legacy device recordings without a safe project binding can be downloaded instead of silently replayed. |
| Dedicated text/photo screens | Session recovery preserves company/project/request identity before dispatch. Lost replies, pauses and timeouts only check that request; an unchanged description is saved once. A proved pre-dispatch refusal can retry the same IDs. |
| Share after save failure | Sharing requires the exact current edit epoch to be saved. Conflicts, failed saves and later edits stop the dialog, including serialized presentation edits on accepted estimates. |
| SMS STOP | Consent updates and audit/replay markers commit atomically. A database error returns 503; the same provider ID can recover after rollback. Signature verification precedes business writes. |
| Removed photos | A durable tenant/project/upload cancellation fence prevents late inserts. Pending removals must finish before generation; unreferenced canceled bytes are cleaned up. |
| PDF identity | Project, recipient and preparer render inputs participate in the cache key. Signed content retains its frozen identity and integrity checks. |
| Legal contact | Only the literal legacy contact placeholder is normalized to the owner-approved `support@xtimator.com`; custom legal text is preserved. |
| Upload limit | R2 tickets sign the exact positive byte length up to 100 MiB and normalized MIME. The browser supplies its native Blob Content-Length. An empty-body SDK checksum is not signed. |
| Landing delivery | Safe managed raster assets use responsive optimization with a visible original-image fallback. Mobile decorative animation, heading hierarchy and privacy-link text were addressed. |
| Contrast | Landing statistics stay readable during their animation. Login submits gain full opacity as soon as enabled. The onboarding custom-service action uses a readable text token. |
| Native image packaging | Standalone tracing includes installed-platform libvips companion libraries. Both QA startup and the Docker image build require a native WebP resize before an artifact is accepted. |
| Release gate | Same-SHA Test and gitleaks success, current main, serialized deployment, immutable image tag, verified health and successful Inngest sync are required. |

## Verified operational state

Production was inspected read-only. Its published revision remains
`1f4863dcb12ac547035295b14197fee9c4f15b4f`.

- The Demo principal already exists, is active, belongs to the dedicated demo
  company and is not a platform administrator. The app is missing
  `DEMO_APP_ORIGIN` and `DEMO_USER_EMAIL`, and its configured domains omit the
  demo host. A public A-record lookup for `demo.xtimator.com` returned NXDOMAIN.
  Origin/permission guards remain intact.
- Production has 253 ledger versions and is missing exactly the three
  migrations listed below. The same three were successfully applied to DEV
  using the pinned Supabase project and verified TLS.
- The catalog check found no public table without RLS that either request role
  could access. Recording/project, photo/project and estimate/project company
  mismatch counts were zero, as was the duplicate-current-estimate project
  count. Historical latest-STOP/current-consent mismatch candidates were also
  zero; no historical consent was changed. These bounded checks are not a
  complete security certification.
- The five latest daily database backups completed successfully. The schedule
  is local-only; no off-site storage is configured in Coolify.
- Xmail already has one active native `support@xtimator.com` mailbox under its
  verified domain. Its MX is `mx.skale.club`; IMAP TLS validates. No mailbox,
  password, campaign or outreach setting was changed. Actual message receipt
  was not exercised.

## Evidence

- Integrated TypeScript check passed on the frozen runtime candidate.
- The compiled frozen candidate passed all 123 selected Chromium desktop and
  emulated mobile-Chrome cases in 2,000.59 seconds: zero failures, skips or
  flaky cases. Metadata identifies `4d50cd1a` and synthetic providers against
  DEV. The campaign's exit code remains 1 because the required native
  mobile-Safari project is absent; its coverage gate was preserved.
- The complete frozen-candidate unit/eval regression passed 11,117 tests with
  zero failures and seven skipped across 1,057 files in 1,334.55 seconds. Six
  PDF assertions require the missing Poppler binary; the live-model evaluation
  requires its absent dedicated key. CI installs Poppler for the PDF checks.
  Focused worker counts overlap and are never added to whole-suite counts.
- The first frozen-candidate run inside the loopback-restricted sandbox had
  11,116 passes and one JPEG/PDF network-control failure. The same file passed
  19/19 outside the sandbox, then the complete run above passed with the proper
  network permission. No test or application assertion was weakened.
- All 148 native QA/release infrastructure tests passed with OpenSSL available
  and loopback/junction permissions. Earlier sandbox/OpenSSL prerequisite
  failures are not application passes.
- The new release preflight accepted the currently published main revision
  `1f4863dc` using Test run #437 and gitleaks run #510. The candidate has not
  been pushed, so its GitHub CI and Linux image checks remain pending.
- Genuine two-connection PostgreSQL DEV checks passed both photo insert orders,
  same-SID SMS serialization, demo exclusion, and complete rollback/recovery
  after a later fanout audit failure. The disposable scratch schema was removed.
- A real Chromium PUT from the actual upload-ticket minter delivered 64,037
  bytes and the normalized MIME to a local sink using fictitious credentials.
  This verifies browser header compatibility, not live R2 CORS/acceptance.
- A real request to the compiled Next image optimizer resized a temporary DEV
  WebP fixture from 1,200 to 640 pixels and 969,702 to 27,723 bytes. The fixture
  was removed. This is a synthetic image-processing check, not a measured
  production LCP or a prediction of real-image savings.
- The Windows standalone inventory records 114 versioned package metadata
  entries and 53 completeness gaps (51 unversioned metadata files and two
  missing metadata files). Next 16.4.6 and Sharp 0.35.5 are present. This is not
  a complete dependency attestation; the Linux Docker artifact must also be
  inventoried by CI. The scanner's gaps were retained rather than suppressed.
- The first compiled browser campaign stopped after three failures (2 passes,
  3 failures, 179 unrun). It exposed missing native sharp companion libraries
  in the traced artifact, and contrast issues on landing/onboarding surfaces.
  Its evidence is retained. The selected-engine retest above passed after the
  corrections; complete native three-engine acceptance is still pending.

The [sanitized evidence receipt](prelaunch-fixes-2026-11-30/evidence.json)
records the tested source revision, separate test counts, retained limitations,
current read-only production findings and zero production mutations. The local
QA public/upstream listeners were confirmed closed after the campaign.

## Production change set for owner review

No step in this section has been executed. The owner's universal rules require
explicit approval before push, merge, deploy or changes to production data,
credentials or billing.

1. Publish the reviewed candidate to GitHub for exact-revision Test, gitleaks
   and the complete macOS native-media/browser acceptance campaign. Keep live
   provider capabilities separate from synthetic browser results.
2. Verify a fresh database backup, then apply these migrations to Coolify, one
   transaction at a time, with a readback of definitions, grants and ledger:
   `20261124160000_pipeline_attempts_error_search.sql`,
   `20261130100000_atomic_sms_consent.sql`,
   `20261130110000_capture_photo_cancellations.sql`.
   Reload the PostgREST schema cache and verify RPC discovery and service-role
   permissions before exposing the new webhook handler.
3. Add `https://demo.xtimator.com` to the existing app's domains, point DNS at
   the Coolify host, set `DEMO_APP_ORIGIN=https://demo.xtimator.com` and use the
   already verified dedicated principal for `DEMO_USER_EMAIL`. Obtain valid TLS
   and verify entry, read-only writes rejection and tenant isolation. No new
   administrator or demo password is needed.
4. Configure a dedicated private off-site destination, proposed R2 bucket
   `xtimator-db-backups`, with bucket-scoped credentials. Keep the existing
   daily schedule and local retention, enable its off-site copy, verify one
   uploaded artifact, and restore into a disposable isolated database on the
   production network. Verify archive checksum/listing, successful restore,
   migration ledger, RLS definitions and bounded integrity counts in that copy;
   remove only the disposable restore database after recording the result.
   Never overwrite the serving database or copy production into DEV. No suitable
   existing Coolify off-site target was found; bucket and
   credential provisioning remain an explicit operational step.
5. Release only after the required evidence passes. The workflow pins
   `ghcr.io/skale-club/xtimator:<full-sha>` and verifies HTTP 200, `ok:true`,
   database/storage checks, any exposed auth readiness, and exact SHA before
   Inngest sync. This health probe does not replace a real Google login check.

Rollback: retain the current full image SHA and existing app configuration
before changes. Restore that image through Coolify and re-verify health and
Inngest. The new schema is additive and can remain while code is rolled back;
do not drop cancellation/audit records that may contain accepted work. Restore
only the Demo configuration keys/domains changed by this operation. Disable the
new off-site schedule destination if it fails while preserving local backups.

## Remaining acceptance

Real Google account linking/recovery, physical iPhone/Android capture and PWA
interruptions, controlled email/SMS/WhatsApp/signature receipts, signed provider
payment callbacks, and paid AI quality/latency/cost evidence still require their
own approved environments and actual evidence. The dedicated AI evaluation key
was absent during the audit. Optional unready integrations must remain disabled.
The native macOS Safari campaign, Linux image/runtime inventory, live R2 upload
acceptance and a fresh deployed Lighthouse measurement also remain required.
The audit's production home LCP of 7.3 seconds has not been replaced by the
synthetic image-resize check.
The owner-accepted Firestore/gRPC and nested Inngest Zod residual dependency
chains were not silently reclassified as fixed.

The dedicated text/photo screens retain uncertain requests for status checking
within the same browser tab, including reloads. If an uncertain POST never
reached the server, they direct the user to the project instead of silently
submitting a fresh paid request. Closing the tab clears this session recovery
record. The audio wizard uses its separate IndexedDB recovery mechanism.
