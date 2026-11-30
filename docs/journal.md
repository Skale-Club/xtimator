# Xtimator development journal

## 2026-11-29 - Adapt the Simula Gol UI Explorer to Xtimator

Owner requested the same local interface workbench for Xtimator. Read the actual
Simula Gol tool, its decision/guide, studio policies, both apps' agent files and
current bounded Notion histories. Xtimator uses Next.js/React/Tailwind with owned
identity and its own databases; its existing normal dev server is inappropriate
for isolated previews. Its authoritative history remains the Xtimator Notion
Journal, not Simula Gol's database.

Added an independent React/Vite entry with a source inventory, 11 real screen
compositions, 21 shared-component fixtures, desktop/tablet/phone comparison,
serial cached screenshots and protected original-source/token editing. The
observed inventory contains 180 route/state entries, 558 component exports,
556 editable files and 43 canonical colour tokens. Unadapted entries are Source
only; this does not claim all Next server pages run inside the workbench.

Source saves validate TS/TSX/CSS, reject stale revisions and linked paths, preserve
exact backups and replace the source atomically. The token picker preserves HSL
channels and alpha. Explicit local adapters block service actions/navigation;
preview fetch, form submission and external resource connections are disabled.
The tool starts no Next server, login, database, Inngest, provider or paid AI call.
Existing Vite 8.0.8/PostCSS 8.5.9 lock entries are now explicit dev dependencies;
the installation needs no new download.

Tests actually run in the staged adapter against actual Xtimator sources:
18 focused workspace/cache/HTTP tests passed; Explorer TypeScript including the
real component graph passed; isolated Vite build passed with a large-chunk
warning. Real browser checks passed search/reset, original Button source,
cached gallery image, 12 comparison frames, standalone estimate at three widths
and phone catalog layout. All 32 fixtures mounted with loaded fonts and no
recorded page error at all three widths: 96 checks. Actual Button, Switch and
Dialog interactions passed; every canonical token exposes a native picker.
Synthetic HTTP source save/undo restored exact original bytes and exercised
bad key/origin/content type, traversal, stale revision and invalid syntax.

The first sandbox HTTP attempt was denied; elevated local testing passed. The
first separate browser attempt timed out against the sandbox server; restarting
only the task-owned service outside that isolation corrected access. Original
attempt evidence is retained. Studio validation was invoked with a task-owned
45-second bound; its exact result is recorded separately. No full ordinary
Next production build, live integration, PDF change, physical-device acceptance,
feature activation or publication was performed.

Delivery is a separate `feat/ui-explorer` worktree based on the existing `dev`
baseline. The main checkout and Simula Gol source are preserved. Engineering
choices remain Under Evaluation; the owner authorized the adaptation scope.
Detailed operation, constraints, decision and roadmap: `docs/ui-explorer.md`.
Evidence: `.local/ui-explorer/evidence/`. Next: use the local tool, add explicit
fixtures when more screen states need review, and release product changes only
through the ordinary Xtimator workflow.

Routing: GPT-6 orchestration, architecture, server isolation, security and final
verification; gpt-6.2-sol workers drafted workspace/catalog, frontend fixtures,
thumbnail cache and browser harness. Root reran the focused and observed checks.


## 2026-11-29 - Use neutral grey and Skale Club blue in UI Explorer

Owner rejected the green-tinted tool interface. Changed only ui-explorer/explorer.css to neutral grey surfaces with canonical Skale Club blue #5173D6 accents and #3B5BBE primary actions. Selected, hover, focus, status, thumbnail, comparison and source-editor colours follow the same palette. Product renderers and their own preview colours are preserved. The same bounded palette correction is applied to Simula Gol UI Explorer. CSS parsing passes; browser evidence and current Notion synchronization are recorded by the completion receipt. No product release.

Palette completion: CSS parse/old-green exclusion and both actual desktop/source/phone observations pass (14 computed colours,2 overflow checks,6 screenshots). Studio validator Incomplete at45 seconds. Xtimator Fix entry and affected Current State synchronized and read back: https://app.notion.com/p/427b7a686121813f82cee1e9c42e4d56. Evidence: .local/ui-explorer/evidence/palette/receipt.json. Estimated8 minutes, actual about7 minutes. No publication.
