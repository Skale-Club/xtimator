import test from 'node:test'
import assert from 'node:assert/strict'
import { academyFixturesEnabledForRuntime, isQaDevelopmentRuntime, qaIntegrationKey } from '../../lib/qa/runtime.ts'

const valid = { XTIMATOR_QA_DEV: '1', NODE_ENV: 'development', DATA_API_MODE: 'supabase', NEXT_PUBLIC_AUTH_MODE: 'owned', NEXT_PUBLIC_SUPABASE_URL: 'https://prmqgcrnpuvpzruyzvuv.supabase.co' }
const compiled = { ...valid, NODE_ENV: 'production', XTIMATOR_QA_PRODUCTION_BUILD: '1',
  APP_ORIGIN: 'https://127.0.0.1:9650', NEXT_PUBLIC_SITE_URL: 'https://127.0.0.1:9650',
  INNGEST_SERVE_HOST: 'http://127.0.0.1:9652' }
test('ordinary production keeps its normal worker registration', () => {
  assert.equal(isQaDevelopmentRuntime({ NODE_ENV: 'production' }), false)
})
test('worker isolation is enabled only by exact development prerequisites', () => {
  assert.equal(isQaDevelopmentRuntime(valid), true)
  for (const patch of [{ NODE_ENV: 'production' }, { DATA_API_MODE: 'postgrest' }, { NEXT_PUBLIC_AUTH_MODE: 'supabase' }, { NEXT_PUBLIC_SUPABASE_URL: 'https://xtimator.com' }, { NEXT_PUBLIC_SUPABASE_URL: '' }]) {
    assert.throws(() => isQaDevelopmentRuntime({ ...valid, ...patch }), /QA runtime/)
  }
})
test('QA never resolves real provider credentials and ordinary runtime remains unchanged', () => {
  assert.equal(qaIntegrationKey('openrouter', valid), 'qa-synthetic-never-a-real-key')
  for (const provider of ['stripe', 'stripe_test', 'resend', 'twilio', 'openai', 'notion']) assert.equal(qaIntegrationKey(provider, valid), null)
  assert.equal(qaIntegrationKey('openrouter', { NODE_ENV: 'production' }), undefined)
  assert.throws(() => qaIntegrationKey('openrouter', { ...valid, NODE_ENV: 'production' }), /QA runtime/)
})

test('a compiled campaign requires exact CI or local opt-in and the production build flag', () => {
  const ci = { ...compiled, GITHUB_ACTIONS: 'true' }
  const local = { ...compiled, XTIMATOR_QA_LOCAL: '1', GITHUB_ACTIONS: 'false' }
  for (const env of [ci, local]) {
    assert.equal(isQaDevelopmentRuntime(env), true)
    assert.equal(qaIntegrationKey('openrouter', env), 'qa-synthetic-never-a-real-key')
    assert.equal(qaIntegrationKey('stripe', env), null)
    assert.equal(isQaDevelopmentRuntime({ ...env, XTIMATOR_QA_DEV: '0' }), false)
    assert.throws(() => isQaDevelopmentRuntime({ ...env, XTIMATOR_QA_PRODUCTION_BUILD: '' }), /QA runtime/)
  }
  for (const patch of [{}, { GITHUB_ACTIONS: 'false' }, { GITHUB_ACTIONS: '1' }, { XTIMATOR_QA_LOCAL: 'true' }, { XTIMATOR_QA_LOCAL: '0' }]) {
    assert.throws(() => isQaDevelopmentRuntime({ ...compiled, ...patch }), /QA runtime/)
  }
})

test('both compiled modes enforce loopback origins and development data and auth', () => {
  for (const patch of [
    { APP_ORIGIN: '' }, { APP_ORIGIN: 'https://127.0.0.1:9651' }, { APP_ORIGIN: 'https://xtimator.com' },
    { NEXT_PUBLIC_SITE_URL: 'https://localhost:9650' }, { NEXT_PUBLIC_SITE_URL: 'https://127.0.0.1:9650/' },
    { INNGEST_SERVE_HOST: 'https://xtimator.com' }, { INNGEST_SERVE_HOST: 'http://127.0.0.1:9653' },
    { NEXT_PUBLIC_SUPABASE_URL: 'https://non-development.invalid' },
    { NEXT_PUBLIC_SUPABASE_URL: `${valid.NEXT_PUBLIC_SUPABASE_URL}/wrong-path` },
    { DATA_API_MODE: 'postgrest' }, { NEXT_PUBLIC_AUTH_MODE: '' }, { NEXT_PUBLIC_AUTH_MODE: 'supabase' },
    { DATA_API_UPSTREAM_URL: '' }, { DATA_API_UPSTREAM_URL: 'https://non-development.invalid' },
    { DATA_API_UPSTREAM_URL: `${valid.NEXT_PUBLIC_SUPABASE_URL}/?wrong-query=1` },
  ]) {
    assert.throws(() => isQaDevelopmentRuntime({ ...compiled, GITHUB_ACTIONS: 'true', ...patch }), /QA runtime/)
    assert.throws(() => isQaDevelopmentRuntime({ ...compiled, XTIMATOR_QA_LOCAL: '1', ...patch }), /QA runtime/)
  }
})

test('Academy fixture content remains unavailable in ordinary production builds', () => {
  const fixtures = { ...compiled, GITHUB_ACTIONS: 'true', ACADEMY_FIXTURES: '1' }
  assert.equal(academyFixturesEnabledForRuntime({ NODE_ENV: 'development', ACADEMY_FIXTURES: '1' }), true)
  assert.equal(academyFixturesEnabledForRuntime({ NODE_ENV: 'production', ACADEMY_FIXTURES: '1' }), false)
  assert.equal(academyFixturesEnabledForRuntime(fixtures), true)
  assert.equal(academyFixturesEnabledForRuntime({ ...fixtures, GITHUB_ACTIONS: '', XTIMATOR_QA_LOCAL: '1' }), true)
  assert.equal(academyFixturesEnabledForRuntime({ ...fixtures, ACADEMY_FIXTURES: '0' }), false)
  assert.throws(() => academyFixturesEnabledForRuntime({ ...fixtures, GITHUB_ACTIONS: '' }), /QA runtime/)
  assert.throws(() => academyFixturesEnabledForRuntime({ ...fixtures, NEXT_PUBLIC_SUPABASE_URL: 'https://non-development.invalid' }), /QA runtime/)
})
