import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadQaRuntimeEnvironment } from './runtime-environment.mjs'
import { isQaDevelopmentRuntime } from '../../lib/qa/runtime.ts'

const DEVELOPMENT = {
  XTIMATOR_QA_DEV: '1',
  DATA_API_MODE: 'supabase',
  NEXT_PUBLIC_AUTH_MODE: 'owned',
  NEXT_PUBLIC_SUPABASE_URL: 'https://prmqgcrnpuvpzruyzvuv.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service',
  XTIMATOR_DATA_JWT_SECRET: 'fixture-data-secret',
}

function scratch(t) {
  const path = mkdtempSync(join(tmpdir(), 'xtimator-qa-runner-test-'))
  t.after(() => rmSync(path, { recursive: true }))
  return path
}

test('local compiled QA masks excluded dotenv settings and ambient credentials', t => {
  const cwd = scratch(t)
  writeFileSync(join(cwd, '.env.production.local'), [
    'GITHUB_ACTIONS=true', 'APP_ORIGIN=https://wrong.invalid', 'INNGEST_SERVE_HOST=https://wrong.invalid',
    'SUPABASE_SECRET_KEY=wrong', 'RESEND_API_KEY=wrong', 'NEXT_PUBLIC_MARKETING_TOKEN=wrong',
    'NODE_OPTIONS=wrong', 'NODE_TLS_REJECT_UNAUTHORIZED=0',
  ].join('\n'))
  const { env, systemEnv } = loadQaRuntimeEnvironment({
    ...DEVELOPMENT, XTIMATOR_QA_LOCAL: '1', GITHUB_ACTIONS: 'false', PATH: 'fixture-path',
    RESEND_API_KEY: 'wrong', STRIPE_SECRET_KEY: 'wrong', HTTP_PROXY: 'https://wrong.invalid',
    INNGEST_EVENT_KEY: 'wrong', DATA_API_UPSTREAM_URL: DEVELOPMENT.NEXT_PUBLIC_SUPABASE_URL,
  }, cwd)

  assert.equal(isQaDevelopmentRuntime(env), true)
  assert.equal(env.GITHUB_ACTIONS, '')
  assert.equal(env.XTIMATOR_QA_LOCAL, '1')
  assert.equal(env.APP_ORIGIN, 'https://127.0.0.1:9650')
  assert.equal(env.NEXT_PUBLIC_SITE_URL, env.APP_ORIGIN)
  assert.equal(env.INNGEST_SERVE_HOST, 'http://127.0.0.1:9652')
  assert.equal(env.INNGEST_BASE_URL, 'http://127.0.0.1:8288')
  assert.equal(env.SUPABASE_SECRET_KEY, DEVELOPMENT.SUPABASE_SERVICE_ROLE_KEY)
  assert.equal(env.XTIMATOR_DATA_JWT_SECRET, DEVELOPMENT.XTIMATOR_DATA_JWT_SECRET)
  assert.equal(env.ACADEMY_FIXTURES, '1')
  assert.equal(env.OPENROUTER_API_KEY, 'qa-synthetic-never-a-real-key')
  assert.equal(env.FIREBASE_API_KEY, 'qa-no-external-auth')
  assert.equal(Buffer.from(env.APP_ENCRYPTION_KEY, 'base64').length, 32)
  assert.match(env.NODE_OPTIONS, /--require .*network-guard\.cjs/)
  assert.equal(env.NODE_TLS_REJECT_UNAUTHORIZED, '')
  assert.equal(env.NEXT_PUBLIC_MARKETING_TOKEN, '')
  assert.equal(env.RESEND_API_KEY, '')
  assert.equal(env.STRIPE_SECRET_KEY, undefined)
  assert.equal(env.HTTP_PROXY, undefined)
  assert.equal(env.INNGEST_EVENT_KEY, undefined)
  assert.deepEqual(systemEnv, { PATH: 'fixture-path' })
})

test('the GitHub Actions path still runs without the local flag', t => {
  const { env } = loadQaRuntimeEnvironment({ ...DEVELOPMENT, GITHUB_ACTIONS: 'true' }, scratch(t))
  assert.equal(env.GITHUB_ACTIONS, 'true')
  assert.equal(env.XTIMATOR_QA_LOCAL, undefined)
  assert.equal(isQaDevelopmentRuntime(env), true)
})

test('compiled local preflight requires an explicit opt-in and validates development data and auth', t => {
  const cwd = scratch(t)
  for (const flags of [{}, { GITHUB_ACTIONS: 'false' }, { GITHUB_ACTIONS: '1' }, { XTIMATOR_QA_LOCAL: '0' }, { XTIMATOR_QA_LOCAL: 'true' }]) {
    assert.throws(() => loadQaRuntimeEnvironment({ ...DEVELOPMENT, ...flags }, cwd), /XTIMATOR_QA_LOCAL=1/)
  }
  for (const patch of [
    { XTIMATOR_QA_DEV: '' }, { DATA_API_MODE: 'postgrest' }, { NEXT_PUBLIC_AUTH_MODE: 'supabase' },
    { NEXT_PUBLIC_SUPABASE_URL: 'https://wrong.invalid' }, { DATA_API_UPSTREAM_URL: 'https://wrong.invalid' },
    { DATA_API_UPSTREAM_URL: `${DEVELOPMENT.NEXT_PUBLIC_SUPABASE_URL}/wrong` },
    { SUPABASE_SERVICE_ROLE_KEY: '' },
  ]) {
    assert.throws(() => loadQaRuntimeEnvironment({ ...DEVELOPMENT, XTIMATOR_QA_LOCAL: '1', ...patch }, cwd), /QA fixtures/)
  }
  for (const key of ['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'XTIMATOR_DATA_JWT_SECRET']) {
    assert.throws(
      () => loadQaRuntimeEnvironment({ ...DEVELOPMENT, XTIMATOR_QA_LOCAL: '1', [key]: '   ' }, cwd),
      new RegExp(`Missing QA prerequisite: ${key}`),
    )
  }
})

test('the actual runner refuses launch before TLS and startup without CI or local opt-in', () => {
  const result = spawnSync(process.execPath, ['scripts/qa/start.mjs'], {
    encoding: 'utf8',
    env: { ...process.env, ...DEVELOPMENT, GITHUB_ACTIONS: 'false', XTIMATOR_QA_LOCAL: '', NODE_OPTIONS: '' },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /The standalone QA runner requires GitHub Actions or XTIMATOR_QA_LOCAL=1/)
})
