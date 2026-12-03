# Interface language coverage and release checks

The catalog audit reached 3,306 source keys in use with 3,636 entries in each translated catalog and zero coverage problems. Its TypeScript analysis checks translation calls, placeholders, and scoped raw copy. The 44 isolated production-browser checks exercise representative first paint, hydration, navigation, and locale changes across desktop Chromium and Firefox, mobile Chrome emulation, and mobile WebKit emulation. The harness uses application components with synthetic data. Authenticated routes and live providers require the release smoke tests below. The final secret-free regression passed 11,188 tests across 1,065 files with no failures, seven tests skipped and one file skipped, in 595.70 seconds (six workers).

## Route and state coverage

| Route or surface | Localized states and controls | Verification |
| --- | --- | --- |
| Sign-in, recovery, and onboarding | Sign-in fields, password and CAPTCHA errors, identity steps, onboarding choices, logo progress and feedback | Catalog audit and focused tests for retained form errors, language changes, onboarding, and sign-out |
| App shell, dashboard, projects, and clients | Navigation, filters, accessibility labels, empty and loading states, project actions, client forms and feedback | Catalog audit and focused component tests. The browser harness covers a representative draft, dialog, toast, and navigation flow |
| Capture and estimate workspace | Recording, upload, generation progress, pause and retry, editor controls, invoices, and share actions | Catalog audit and unit tests for capture progress, generation states, editor behavior, and language scope |
| Price Book and settings | Import steps and results, bulk edits, profile and company settings, billing, integrations, and clipboard controls | Catalog audit and unit tests. The harness uses the real settings card and MCP Copy button |
| Administration | Company and billing controls, events and inbox states, integration forms, validation, and notifications | Catalog audit and unit tests for representative admin actions and inbox transitions |
| Academy | Navigation and progress controls, course selection by request locale, a caption when editorial material uses another language | Catalog audit and unit tests for locale selection. Verify a published course on a real authorized account during smoke testing |
| `/estimate/[token]` and `/estimate/[token]/[estimateSlug]` | Open, protected, expired, and invalid links, public copy, metadata, and render errors | Route unit tests use both token formats and assert that locked and expired links omit content reads and project-specific metadata |
| `/change-order/[token]` | Public actions, document language, metadata, and render errors | Unit tests for public rendering and the token-authorized read |
| Common error, 404, and offline screens | Recovery controls and messages for app and public scopes | Catalog audit and targeted error and locale tests. Verify browser cache behavior on the deployed candidate |

The editor width view and paginated preview use the app language for operator controls and the document language for document labels. Public documents and PDFs continue to use the document locale and the recorded signing snapshot where applicable. The migration leaves Classic and Modern structure, pagination rules, and totals intact. Unit coverage includes document-label parity, editor and paginated rendering, public views, and real PDF buffer generation. Poppler text extraction has its own optional checks.

## Deliberate exceptions and limits

- Static blog and industry content and the public legal pages remain English. Academy course text, contractor estimate content, customer data, provider identifiers, and brand assets retain their original language or values. See the [content boundary inventory](content-boundaries.json).
- A browser with blocked cookies can apply its preference to interactive controls. Server metadata and content selection still use the locale on the request or default to English. Academy marks an available course in another language.
- No production baseline comparison was recorded for time to first byte (TTFB) or cumulative layout shift (CLS). Brotli-compressed serialized catalog data grew by 64,682 bytes, from 34,356 B to 99,038 B. Route JavaScript was outside that measurement.
- The final secret-free suite reported seven skips. The source identifies four PDF checks that depend on optional `pdftotext` and a live model evaluation gated by `EVAL_LIVE`. Skips are excluded from the pass count. CI installs the PDF reader before its normal full-suite gate. The local final log is `.local/i18n/i18n-full-unit-verified.log`.
- The candidate adds no runtime missing-key telemetry. CI catches static catalog gaps. Missing translations and sanitized provider-error fallbacks display generic UI copy. Keep private request values and provider diagnostics out of release evidence.

## Release checklist

1. Integrate the candidate with the latest primary work and resolve overlaps with concurrent changes. Verify the exact integrated commit and keep local logs, environment files, and credentials outside the release commit.
2. Confirm the production TypeScript gate and review the full-project typecheck. Run the full secret-free unit and eval suite twice, the catalog audit, the production build, and the 44 browser checks with the CI-pinned browsers. Record skips and compare lint with the baseline.
3. On physical iOS Safari and Android Chrome, check the saved language on cold start and navigation. Confirm draft contents and focus survive a language change. Exercise the actual authenticated flow and the recording, camera, and upload controls with authorized test data and configured test providers. Verify a published Academy lesson on an eligible account.
4. Using disposable documents, verify the editor width and page views, both public estimate routes, the change-order route, and the generated PDF. Check metadata as an anonymous visitor before and after unlocking a protected link. Verify the translated expired state, confirm that protected project copy stays behind the gate, and compare totals across views. Use a document whose language differs from the operator's UI language.
5. Once the release is authorized, follow GitHub Actions through GHCR and Coolify. Check the expected commit and full health response at `/api/health`, then confirm the Inngest endpoint resync and an expected background job. Use the normal rollback path if the release fails. See the [operating guide](README.md).
