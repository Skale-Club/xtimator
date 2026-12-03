# Interface language

Xtimator ships interface copy for English (`en`), Brazilian Portuguese (`pt`), and Spanish (`es`). The server and browser resolve that copy synchronously from the same checked-in catalog. Rendering does not call the translation endpoint or read a browser translation cache.

See the [coverage matrix and release checks](coverage-and-release.md) for the evidence boundaries and deployment acceptance work. The [execution plan](https://app.notion.com/p/42bb7a686121814784e4def609532a51) records the original diagnosis and acceptance contract.

## Locale selection and scope

- The app reads `academy_ui_lang` from the incoming request. A valid cookie determines the initial UI language. The preference is stored per browser and origin. A visitor without a preference starts in English.
- When a visitor has only the legacy `language` localStorage preference, the bootstrap migrates a valid non-English choice before revealing the interface. If the cookie write succeeds, the browser reloads once so the server sees the choice. If the write fails, hydration applies the browser preference without another reload. Client controls can use the in-memory language when both stores are unavailable. Server content and metadata still use the incoming request locale, which defaults to English without a valid cookie.
- A language change updates the active provider and saves the choice where browser storage permits. Tab synchronization rereads the preference on storage, focus, and page restoration and propagates choices through a same-origin broadcast channel. A persisted change triggers a router refresh to invalidate responses prefetched in the previous language. `RequestLocaleContent` defers locale-dependent server data when an incoming payload carries a different locale from the persisted choice. Interactive controls translate at render time so their drafts and focus survive language changes.
- `useTranslation()` follows the nearest language scope. `useAppTranslation()` keeps operator controls in the app language inside a document scope. A new estimate takes its language from the explicit override, then the client preference, the company default, the selected non-English app language, and finally English. Estimate content, public links, PDF labels, and change-order surfaces follow the document language. Signed content continues to use its recorded snapshot. Public estimate metadata and errors use the known document language, with the password gate before any protected content read. A missing document has no document locale to apply.
- Blog, industry articles, and legal pages stay English and retain their shared static HTML cache. The app preference takes effect again when the visitor returns to a localized page. Academy uses the app setting for its controls, chooses an available editorial course for the request locale, and labels any course shown in a different language. Brand names, provider identifiers, and customer-entered text remain literal.

## Adding interface copy

Use a finite English source string as the key and add both Portuguese and Spanish entries. Pass names, counts, and other values separately. This keeps each message auditable and preserves parameter values in every language.

```tsx
<T text="Welcome back, {name}" values={{ name }} />
```

Use `t(source, values)` for attributes and `tn(one, other, count, values)` for plurals. Give both plural keys a catalog entry and use `{count}` where the number appears. Use `createTranslator(language)` for server copy such as metadata. Keep interactive labels under the relevant client scope so they update even when the server cannot see a changed preference.

Pass `localizedNotice(t, source, values)` to Sonner so existing app notices and late responses follow the current app language. Notices from document scope retain their document locale. Store English error keys in form and action state. `FormMessage` and `LocalizedError` translate at render time. Pass only recognized user-facing errors through `pickUiError` and supply a cataloged fallback for unexpected provider details.

Run `npm run i18n:check` for missing catalog entries, dynamic keys, placeholder mismatches, conflicts, and translation endpoint references. Use `npm run i18n:audit -- --json` to inspect the source inventory and its content boundaries.

An unexpected missing PT/ES message uses a precompiled localized fallback. It never starts an AI request or displays the English source. Required source gaps still fail the catalog gate; the fallback does not count as coverage. Review any new exception in `content-boundaries.json` rather than broadly excluding a feature.

## Validation

Run the production type gate, catalog check, and secret-free suite from the checkout.

```powershell
npx tsc --noEmit -p tsconfig.ci.json
npm run i18n:check
npx vitest run tests/unit tests/eval
npm run build -- --webpack
```

CI reruns the unit and eval suite to check cross-file isolation. Its browser job installs the pinned browsers and uses an isolated production harness for first-frame and navigation coverage. The fixture requires neither app authentication nor provider credentials. Build and start it in one terminal, then run Playwright in another.

```powershell
node scripts/i18n/production-harness.mjs build
node scripts/i18n/production-harness.mjs start
```

```powershell
npx playwright install chromium firefox webkit
$env:PLAYWRIGHT_I18N_PRODUCTION = '1'
npx playwright test --config playwright.i18n.config.ts
```

Before integration, the translation candidate passed the full webpack build, 126 focused tests across 16 files, and all 44 production-harness browser tests. Desktop Chromium, mobile Chrome emulation, and mobile WebKit emulation passed 33 tests in 31.4 seconds. Desktop Firefox 153.0 passed 11 tests in 10.2 seconds. The Firefox run used an installed Playwright browser build (1538) through `PLAYWRIGHT_I18N_FIREFOX_EXECUTABLE` because the pinned local build (1511) was absent. Combined release evidence is recorded in the [release Journal](https://app.notion.com/p/42bb7a686121812b97bacc187b9b2cc3).

The catalog audit found 3,306 keys in use, 3,636 entries per language, zero dynamic keys, and zero coverage problems. The lint comparison against base commit `92885d75` found zero introduced errors or warnings. The existing repository lint baseline still reports diagnostics. The final secret-free unit and eval run **passed**: 1,065 files and 11,188 tests passed, with one file and seven tests skipped; no failures. It took 595.70 seconds with six workers. Staged gitleaks and whitespace checks passed.

Brotli-compressed catalog JSON grew from 34,356 B to 99,038 B. This measures serialized catalog data, not route JavaScript bytes. Baseline production TTFB and layout-shift comparisons were not measured locally. Keep local verification logs under `.local/i18n/`.

The browser tests use the real locale providers, navigation and representative controls inside an isolated production fixture. They do not claim a complete authenticated journey through every route or acceptance on physical phones. Hosted Google/Stripe flows, real delivery providers, live-account data and a production smoke check remain release acceptance work. PDF and document regressions are also covered by the existing unit suite. Four optional PDF text-reader cases require local Poppler; the live model evaluation is gated separately. Skipped cases are excluded from the pass count. The final full-suite log is `.local/i18n/i18n-full-unit-verified.log`.

## Release and rollback

The translation work originated on `codex/deterministic-i18n`, based on `92885d75`, and is integrated with the client, capture, editor and onboarding work for the combined release. Current release checks and the observed production SHA live in the release Journal linked above. Translation itself requires no database migration; the accompanying exact-match starter-photo cleanup is a separate, explicitly authorized migration with before-value backup and readback. The health route's required `Request` parameter satisfies Next.js build-time route validation and preserves the full and quick probes.

The authenticated, rate-limited `POST /api/translate` endpoint still serves legacy clients through the existing database cache and provider. Keep it available while older clients or a rollback may use it.

For a release rollback, redeploy the last known-good GHCR image in Coolify using its release SHA. Verify the deployed commit with `/api/health` and run the standard Inngest resync. Revert the release commits through the normal GitHub Actions release flow if the source branch also needs to be rolled back. The existing preference keys and translation data support rollback without a database restore.
