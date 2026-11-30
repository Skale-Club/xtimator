import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { QA_APP_ORIGIN, requireQaDevelopment } from '../../tests/qa/fixtures/development.ts'

const SYSTEM_KEYS = ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'CI']
const DOTENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local']

export function loadQaRuntimeEnvironment(source, cwd = process.cwd()) {
  const githubActions = source.GITHUB_ACTIONS === 'true'
  const local = source.XTIMATOR_QA_LOCAL === '1'
  if (!githubActions && !local) {
    throw new Error('The standalone QA runner requires GitHub Actions or XTIMATOR_QA_LOCAL=1')
  }
  const { supabaseOrigin, serviceKey } = requireQaDevelopment(QA_APP_ORIGIN, source)
  for (const key of ['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'XTIMATOR_DATA_JWT_SECRET']) {
    if (!source[key]?.trim()) throw new Error(`Missing QA prerequisite: ${key}`)
  }

  const systemEnv = Object.fromEntries(SYSTEM_KEYS.filter(key => source[key]).map(key => [key, source[key]]))
  const env = { ...systemEnv }
  // Next loads dotenv files itself. Blank their excluded settings so it
  // cannot reintroduce an ambient provider credential or QA override.
  for (const file of DOTENV_FILES.map(name => resolve(cwd, name))) {
    if (!existsSync(file)) continue
    for (const match of readFileSync(file, 'utf8').matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)) env[match[1]] = ''
  }
  Object.assign(env, {
    NODE_ENV: 'production',
    TZ: 'UTC',
    ...(githubActions ? { GITHUB_ACTIONS: 'true' } : { XTIMATOR_QA_LOCAL: '1' }),
    XTIMATOR_QA_DEV: '1',
    XTIMATOR_QA_PRODUCTION_BUILD: '1',
    DATA_API_MODE: 'supabase',
    DATA_API_UPSTREAM_URL: supabaseOrigin,
    NEXT_PUBLIC_AUTH_MODE: 'owned',
    NEXT_PUBLIC_SUPABASE_URL: supabaseOrigin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    SUPABASE_SECRET_KEY: serviceKey,
    XTIMATOR_DATA_JWT_SECRET: source.XTIMATOR_DATA_JWT_SECRET,
    NEXT_PUBLIC_SITE_URL: QA_APP_ORIGIN,
    APP_ORIGIN: QA_APP_ORIGIN,
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    GOOGLE_AUTH_PROJECT_ID: 'skaleclub',
    FIREBASE_API_KEY: 'qa-no-external-auth',
    FIREBASE_AUTH_DOMAIN: 'qa.invalid',
    OPENROUTER_API_KEY: 'qa-synthetic-never-a-real-key',
    STORAGE_PROVIDER: 'supabase',
    ACADEMY_FIXTURES: '1',
    INNGEST_DEV: '1',
    INNGEST_BASE_URL: 'http://127.0.0.1:8288',
    INNGEST_SERVE_HOST: 'http://127.0.0.1:9652',
    NEXT_TELEMETRY_DISABLED: '1',
    QA_NETWORK_LOG: resolve(cwd, 'qa-results/network.jsonl'),
    NODE_OPTIONS: `--max-old-space-size=3072 --require ${JSON.stringify(resolve(cwd, 'scripts/qa/network-guard.cjs'))}`,
  })
  return { env, systemEnv }
}
