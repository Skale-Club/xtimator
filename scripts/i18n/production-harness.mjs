import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A small production build for browser tests. It imports real i18n and UI code
// without initializing the app's authentication, branding, or provider clients.
const repo = fileURLToPath(new URL('../../', import.meta.url))
const harness = join(repo, '.local', 'i18n-production')
const nextCli = join(repo, 'node_modules', 'next', 'dist', 'bin', 'next')
const mode = process.argv[2] ?? 'build'

if (!['build', 'start'].includes(mode)) {
  throw new Error('Usage: node scripts/i18n/production-harness.mjs build|start')
}

const rootLayout = `
import { AppLanguageProvider } from '@/lib/i18n/app-language-provider'
import { uiLanguageBootstrapScript, uiLanguageBootstrapStyle } from '@/lib/i18n/locale-bootstrap'
import { DEFAULT_UI_LANGUAGE } from '@/lib/i18n/locale-config'
import { readRequestUiLanguage } from '@/lib/i18n/request-locale'
import { Toaster } from '@/components/ui/sonner'
import './harness.css'

export default async function Layout({ children }: { children: React.ReactNode }) {
  const initialLanguage = await readRequestUiLanguage()
  return <html lang={initialLanguage ?? DEFAULT_UI_LANGUAGE} suppressHydrationWarning>
    <head>
      {initialLanguage === null && <>
        <style>{uiLanguageBootstrapStyle}</style>
        <script dangerouslySetInnerHTML={{ __html: uiLanguageBootstrapScript }} />
      </>}
    </head>
    <body>
      <AppLanguageProvider initialLanguage={initialLanguage}>
        {children}
        <Toaster />
      </AppLanguageProvider>
    </body>
  </html>
}
`

const route = (source, probe) => `
import { T } from '@/components/i18n/t'
import { RequestLocaleContent } from '@/lib/i18n/language-context'
import { readRequestUiLanguage } from '@/lib/i18n/request-locale'
import { translateText } from '@/lib/i18n/translator'
import { SettingsCard } from '@/components/settings/settings-ui'
import { CopyButton } from '@/app/(app)/settings/integrations/mcp/copy-button'

export default async function Page() {
  const language = await readRequestUiLanguage()
  return <>
    <h1 data-i18n-probe="${probe}" data-request-language={language ?? 'en'}><T>${source}</T></h1>
    {language && <RequestLocaleContent language={language}>
      <p data-i18n-server-probe="${probe}" lang={language}>{translateText('${source}', language)}</p>
    </RequestLocaleContent>}
    <SettingsCard
      title={<span data-i18n-probe="theme"><T>Theme</T></span>}
      description={<span data-testid="fixture-theme-help"><T>Applies to this device only.</T></span>}
    >
      <span data-i18n-probe="copy-url"><CopyButton value="https://example.invalid/mcp" label="Copy URL" /></span>
    </SettingsCard>
  </>
}
`

if (mode === 'build') {
  const files = {
    'package.json': JSON.stringify({ name: 'xtimator-i18n-production-harness', private: true }),
    'next.config.mjs': 'export default { experimental: { cpus: 1, externalDir: true } }\n',
    'tsconfig.json': JSON.stringify({
      extends: '../../tsconfig.json',
      compilerOptions: { paths: { '@/*': ['../../*'] } },
      include: ['next-env.d.ts', 'app/**/*.tsx', '.next/types/**/*.ts'],
    }),
    'app/layout.tsx': rootLayout,
    'app/harness.css': `
      body { font: 1rem system-ui; color: #151515; background: #fff; }
      main { max-width: 28rem; display: grid; gap: .75rem; margin: 1rem auto; }
      nav { display: flex; gap: 1rem; }
      [role="menu"] { background: #fff; }
      [role="menuitem"] { padding: .3rem .6rem; cursor: pointer; }
    `,
    'app/dev/i18n/layout.tsx': `
      import { I18nFixture } from '@/app/dev/i18n/fixture'
      export default function Layout({ children }: { children: React.ReactNode }) {
        return <I18nFixture>{children}</I18nFixture>
      }
    `,
    'app/dev/i18n/page.tsx': route('Dashboard', 'first-page'),
    'app/dev/i18n/second/page.tsx': route('Settings', 'second-page'),
  }
  for (const [name, contents] of Object.entries(files)) {
    const path = join(harness, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
}

const args = mode === 'build'
  ? ['build', harness, '--webpack']
  : ['start', harness, '--hostname', '127.0.0.1', '--port', '9642']
const result = spawnSync(process.execPath, [nextCli, ...args], {
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  stdio: 'inherit',
  windowsHide: true,
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
