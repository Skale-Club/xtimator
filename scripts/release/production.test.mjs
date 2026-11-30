import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchesDeployHealth, queueDeployment, verifyReleaseChecks, verifyRollout } from './production.mjs'

const SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const REPOSITORY = 'Skale-Club/xtimator'
const GH_REPO = 'https://api.github.com/repos/skale-club/xtimator'
const APP_UUID = 'cf1cqh0bq8jyw91e78tcw8c6'
const APP_URL = `https://coolify.skale.club/api/v1/applications/${APP_UUID}`
const DEPLOY_URL = `https://coolify.skale.club/api/v1/deploy?uuid=${APP_UUID}`
const HEALTH_URL = 'https://xtimator.com/api/health'
const SYNC_URL = 'https://xtimator.com/api/inngest'
const ENV = {
  DEPLOY_SHA: SHA,
  GITHUB_REPOSITORY: REPOSITORY,
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_TOKEN: 'test-github-token',
  COOLIFY_TOKEN: 'test-coolify-token',
}
const HEALTHY = { ok: true, db: 'ok', storage: 'ok', commit: SHA }

const run = (overrides = {}) => ({
  run_number: 19,
  head_branch: 'main',
  head_sha: SHA,
  head_repository: { full_name: REPOSITORY },
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  ...overrides,
})

function mockHttp(handle) {
  const calls = []
  const logs = []
  const waits = []
  return {
    calls,
    logs,
    waits,
    log: (message) => logs.push(message),
    pause: async (time) => { waits.push(time) },
    http: async (url, options) => {
      const call = { method: 'GET', ...options, url }
      calls.push(call)
      return handle(call, calls.length)
    },
  }
}

function fakeGitHub({ tests = [run()], scans = [[run()]], main = [SHA] } = {}) {
  const scanResponses = [...scans]
  const mainResponses = [...main]
  return mockHttp(({ url }) => {
    const endpoint = new URL(url)
    if (url === `${GH_REPO}/branches/main`) {
      return Response.json({ name: 'main', commit: { sha: mainResponses.length > 1 ? mainResponses.shift() : mainResponses[0] } })
    }
    if (endpoint.pathname.endsWith('/test.yml/runs')) return Response.json({ workflow_runs: tests })
    if (endpoint.pathname.endsWith('/gitleaks.yml/runs')) {
      return Response.json({ workflow_runs: scanResponses.length > 1 ? scanResponses.shift() : scanResponses[0] })
    }
    throw new Error('Unexpected test request')
  })
}

test('allows a main release only after its exact Test and pending gitleaks push runs succeed', async () => {
  const mock = fakeGitHub({ scans: [[run({ status: 'queued', conclusion: null })], [run()]] })
  await verifyReleaseChecks(ENV, mock)

  assert.deepEqual(mock.waits, [25_000])
  assert.equal(mock.calls.filter(({ url }) => url === `${GH_REPO}/branches/main`).length, 2)
  for (const call of mock.calls) {
    const url = new URL(call.url)
    assert.equal(url.origin, 'https://api.github.com')
    assert.equal(call.method, 'GET')
    assert.equal(call.redirect, 'error')
    assert.equal(call.headers.Authorization, `Bearer ${ENV.GITHUB_TOKEN}`)
    if (url.pathname.endsWith('/runs')) {
      assert.equal(url.searchParams.get('branch'), 'main')
      assert.equal(url.searchParams.get('head_sha'), SHA)
      assert.equal(url.searchParams.get('event'), 'push')
    }
  }
  assert.ok(mock.logs.every((line) => !line.includes(ENV.GITHUB_TOKEN)))
})

test('fails missing Coolify credentials and invalid manual targets before sending any request', async () => {
  const mock = fakeGitHub()
  await assert.rejects(verifyReleaseChecks({ ...ENV, COOLIFY_TOKEN: ' ' }, mock), /COOLIFY_TOKEN is required/)
  await assert.rejects(verifyReleaseChecks({ ...ENV, GITHUB_REF: 'refs/tags/release' }, mock), /require the main branch/)
  await assert.rejects(verifyReleaseChecks({ ...ENV, GITHUB_REPOSITORY: 'fork/xtimator' }, mock), /Xtimator GitHub repository/)
  await assert.rejects(verifyReleaseChecks({ ...ENV, DEPLOY_SHA: SHA.slice(0, 7) }, mock), /full Git commit SHA/)
  assert.equal(mock.calls.length, 0)
})

test('rejects successful Test runs from a different SHA, branch, event or fork', async () => {
  const mock = fakeGitHub({ tests: [
    run({ head_sha: OTHER_SHA }),
    run({ head_branch: 'dev' }),
    run({ event: 'pull_request' }),
    run({ event: 'workflow_dispatch' }),
    run({ head_repository: { full_name: 'fork/xtimator' } }),
  ] })
  await assert.rejects(verifyReleaseChecks(ENV, mock), /Test has no push run/)
  assert.ok(!mock.calls.some(({ url }) => url.includes('gitleaks.yml')))
})

test('rejects invalid Test or gitleaks conclusions and fails missing scans', async () => {
  for (const badTest of [run({ conclusion: 'failure' }), run({ conclusion: 'skipped' }), run({ status: 'in_progress' })]) {
    const mock = fakeGitHub({ tests: [badTest, run({ run_number: 18 })] })
    await assert.rejects(verifyReleaseChecks(ENV, mock), /Test run #19 has not completed successfully/)
  }
  await assert.rejects(verifyReleaseChecks(ENV, fakeGitHub({ scans: [[]] })), /gitleaks has no push run/)
  await assert.rejects(verifyReleaseChecks(ENV, fakeGitHub({ scans: [[run({ conclusion: 'failure' })]] })), /gitleaks run #19 has not completed successfully/)
})

test('bounds a still-pending gitleaks run to roughly five minutes', async () => {
  const mock = fakeGitHub({ scans: [[run({ status: 'in_progress', conclusion: null })]] })
  await assert.rejects(verifyReleaseChecks(ENV, mock), /gitleaks did not finish/)
  assert.equal(mock.calls.filter(({ url }) => url.includes('gitleaks.yml')).length, 11)
  assert.equal(mock.waits.reduce((sum, time) => sum + time), 250_000)
})

test('rejects a superseded SHA before build and during preflight if main advances', async () => {
  const stale = fakeGitHub({ main: [OTHER_SHA] })
  await assert.rejects(verifyReleaseChecks(ENV, stale), /not the current head of main/)
  assert.equal(stale.calls.length, 1)

  const superseded = fakeGitHub({ main: [SHA, OTHER_SHA] })
  await assert.rejects(verifyReleaseChecks(ENV, superseded), /not the current head of main/)
})

test('rechecks main, sets the exact SHA tag, verifies the app readback, then queues deployment', async () => {
  const mock = mockHttp(({ url, method }) => {
    if (url === `${GH_REPO}/branches/main`) return Response.json({ name: 'main', commit: { sha: SHA } })
    if (url === APP_URL && method === 'PATCH') return new Response(null, { status: 204 })
    if (url === APP_URL) return Response.json({
      uuid: APP_UUID,
      docker_registry_image_name: 'ghcr.io/skale-club/xtimator',
      docker_registry_image_tag: SHA,
      http_basic_auth_password: 'redact-me',
    })
    return Response.json({ deployments: [] })
  })
  await queueDeployment(ENV, mock)

  assert.deepEqual(mock.calls.map(({ method, url }) => [method, url]), [
    ['GET', `${GH_REPO}/branches/main`], ['PATCH', APP_URL], ['GET', APP_URL], ['POST', DEPLOY_URL],
  ])
  assert.deepEqual(JSON.parse(mock.calls[1].body), { docker_registry_image_tag: SHA })
  assert.equal(mock.calls[0].headers.Authorization, `Bearer ${ENV.GITHUB_TOKEN}`)
  assert.ok(mock.calls.slice(1).every(({ headers, redirect }) => headers.Authorization === `Bearer ${ENV.COOLIFY_TOKEN}` && redirect === 'error'))
  assert.ok(mock.logs.every((line) => !/redact-me|test-(?:github|coolify)-token/.test(line)))
})

test('stale main, insufficient Coolify permissions and tag mismatches never queue a deploy', async () => {
  const stale = fakeGitHub({ main: [OTHER_SHA] })
  await assert.rejects(queueDeployment(ENV, stale), /not the current head of main/)
  assert.equal(stale.calls.length, 1)

  const denied = mockHttp(({ url }) => url === APP_URL
    ? new Response('sensitive-provider-response', { status: 403 })
    : Response.json({ name: 'main', commit: { sha: SHA } }))
  await assert.rejects(queueDeployment(ENV, denied), { message: 'Coolify application update returned HTTP 403.' })
  assert.equal(denied.calls.length, 2)

  const wrongTag = mockHttp(({ url, method }) => {
    if (url !== APP_URL) return Response.json({ name: 'main', commit: { sha: SHA } })
    if (method === 'PATCH') return new Response(null, { status: 204 })
    return Response.json({ uuid: APP_UUID, docker_registry_image_name: 'ghcr.io/skale-club/xtimator', docker_registry_image_tag: 'latest' })
  })
  await assert.rejects(queueDeployment(ENV, wrongTag), /did not confirm the requested image and SHA/)
  assert.ok(wrongTag.calls.every(({ method }) => method !== 'POST'))
})

test('health requires HTTP 200, a parsed exact commit and every exposed readiness probe', () => {
  assert.equal(matchesDeployHealth(200, HEALTHY, SHA), true)
  assert.equal(matchesDeployHealth(200, { ...HEALTHY, auth: 'ok' }, SHA), true)
  assert.equal(matchesDeployHealth(503, HEALTHY, SHA), false)
  for (const invalid of [
    JSON.stringify(HEALTHY),
    { ...HEALTHY, ok: 'true' },
    { ...HEALTHY, commit: `${SHA}-other` },
    { ...HEALTHY, commit: OTHER_SHA, error: `"commit":"${SHA}"` },
    { ...HEALTHY, db: 'fail' },
    { ...HEALTHY, storage: undefined },
    { ...HEALTHY, auth: 'fail' },
    { ...HEALTHY, auth: null },
  ]) {
    assert.equal(matchesDeployHealth(200, invalid, SHA), false)
  }
})

test('does not sync on the old, malformed or unhealthy response and retries until sync HTTP 200', async () => {
  const replies = [
    Response.json({ ...HEALTHY, commit: OTHER_SHA }),
    new Response(`invalid JSON with commit ${SHA}`),
    Response.json(HEALTHY, { status: 503 }),
    Response.json({ ...HEALTHY, auth: 'fail' }),
    Response.json(HEALTHY),
    new Response('sensitive-sync-response', { status: 202 }),
    Response.json({ ...HEALTHY, auth: 'ok' }),
    new Response(null, { status: 200 }),
  ]
  const mock = mockHttp((_, count) => replies[count - 1])
  await verifyRollout(ENV, mock)

  assert.deepEqual(mock.calls.map(({ method, url }) => [method, url]), [
    ['GET', HEALTH_URL], ['GET', HEALTH_URL], ['GET', HEALTH_URL], ['GET', HEALTH_URL],
    ['GET', HEALTH_URL], ['PUT', SYNC_URL], ['GET', HEALTH_URL], ['PUT', SYNC_URL],
  ])
  assert.equal(mock.waits.length, 5)
  assert.ok(mock.logs.every((line) => !line.includes('sensitive-sync-response')))
})

test('fails rollout when Inngest never returns HTTP 200 for the healthy release', async () => {
  const mock = mockHttp(({ url }) => url === HEALTH_URL
    ? Response.json(HEALTHY)
    : new Response(null, { status: 204 }))
  await assert.rejects(verifyRollout(ENV, mock), /Could not verify production commit/)
  assert.equal(mock.calls.filter(({ method }) => method === 'PUT').length, 10)
  assert.equal(mock.waits.length, 9)
})
