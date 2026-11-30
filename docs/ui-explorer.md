# UI Explorer

Local interface workbench adapted from Simula Gol on 2026-11-29. It imports the
real Xtimator React components and shared stylesheet. It runs separately from
Next.js, with no database, login, Inngest, AI, messaging or billing service.

## Run

From this Xtimator checkout:

```powershell
npm run ui:explorer:open
```

The launcher reuses or starts the local process, then opens
http://127.0.0.1:5190/ui-explorer/. `scripts/open-ui-explorer.ps1 -NoBrowser`
starts/checks the service without opening a browser. Pass `-Port 5191` to use a
different port. `npm run ui:explorer` runs in the foreground. Stop that foreground
process with Ctrl+C; the background PID and logs are in `.local/ui-explorer/`.
Stop only the identified tool process, never every Node process on the machine.

Requires the existing Node dependencies and the free installed `agent-browser`
CLI. Override its path with `AGENT_BROWSER_CLI`. Vite and PostCSS are now declared
explicitly as development dependencies at their already locked versions. No
paid service or new package download is required on this machine.

## Use

- Screens: searchable recursive inventory of real route modules, with explicit
  fixtures for populated, empty and loading dashboard, clients and projects,
  price book, and the shared estimate. These are presentational compositions of
  the real components with fictional props, not authenticated Next server pages.
  Modules without an adapter are honestly labeled Source only.
- Components: exported shared React components are discovered automatically,
  including shadcn export lists, default exports and forwarded components.
  Twenty-one dedicated fixtures provide interactive variant, form and dialog
  states. Remaining exports are Source only.
- Inspect: compare actual 1440 x 900, 768 x 1024 and 390 x 844 frame viewports;
  switch to one device, zoom, reload, open the fixture or inspect its source.
- Tokens: edit the actual first unscoped `:root` colour declarations in
  `app/globals.css`. Native colour pickers preserve bare HSL channels and alpha;
  the raw CSS input supports the original formats. Experiments affect only the
  preview. Save updates shared source, retaining comments and dark/responsive
  overrides. Reset clears the experiment.
- Files: inspect and edit enumerated UI source, including document design tokens.
  Saves validate syntax, require the last-read content revision and keep exact
  previous bytes. Undo last save is another checked write. This is a source
  editor; it does not provide freeform dragging or edit design documents.

The dense gallery displays real serial cached screenshots, not dozens of live
apps. Failed or queued captures remain labeled; prior successful images remain
available during a refresh. Screenshot keys include source and fixture content;
refresh the catalog after external edits.

## Isolation and release boundaries

The service binds to loopback only, rejects foreign hosts/origins and requires a
per-process key for JSON writes. File inventory excludes API/server modules,
secrets, linked paths and hard links. Each write rechecks the file revision,
retains a backup and replaces the source atomically. Backup/cache/log paths are
ignored under `.local/ui-explorer/`.

Explicit adapters replace Next navigation and action/query imports. Server-only
imports fail closed. Preview fetches and native form submissions are blocked;
the Content Security Policy blocks external connections and resources. A button
can change a fixture's local state; real account, customer and financial actions
are unavailable. No environment file is loaded by this Vite entry.

The ordinary Next application, document renderers and production configuration
remain intact. Next.js does not route or publish this top-level development
entry. The isolated build is verification output, not an editor deployment: its
editing API still requires the local service. Saved product changes need the
ordinary editor/share/PDF checks and an authorized release.

## Verification

```powershell
npm run ui:explorer:test
npm run ui:explorer:check
npm run ui:explorer:build
npm run ui:explorer:verify
npm run ui:explorer:fixtures
```

The browser commands require the local service. Evidence and screenshots are
written beneath `.local/ui-explorer/evidence/`. No ordinary Next production
build, live integration, physical device acceptance or publication is implied.

## Decision and roadmap

Status: owner requested the same UI Explorer workflow for Xtimator. The local
Vite adapter and explicit fixtures are implemented engineering choices Under
Evaluation, not a new product or deployment decision. Reusing the existing
workbench avoids a duplicated component gallery; a Next authenticated preview
would unnecessarily introduce accounts, service connections and side effects.
Storybook would add a second tool/dependency system without replacing the
source/token editor. Cost: explicit adapters are required for more screen states.

Implemented locally: inventory, real fixtures, three-device comparison, serial
cached images, shared token preview/save and revision-protected source editor.
Expand independent preview coverage as more screens need review. Unadapted
pages remain Source only. Product review and release are separate. Roll back
the tool's runtime effect by stopping its identified process; preserve backup
files and use normal history-aware reversal for source edits already saved.


### Owner palette correction - 2026-11-29

The workbench uses neutral grey surfaces and Skale Club blue accents (#5173D6, with #3B5BBE primary actions). Green-tinted chrome is superseded. This tool palette does not override the real components inside preview frames.
