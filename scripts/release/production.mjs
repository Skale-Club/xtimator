import { setTimeout as delay } from 'node:timers/promises'

const REPOSITORY = 'skale-club/xtimator'
const GITHUB_REPO_API = `https://api.github.com/repos/${REPOSITORY}`
const MAIN = 'main'
const COOLIFY_API = 'https://coolify.skale.club/api/v1'
const APP_UUID = 'cf1cqh0bq8jyw91e78tcw8c6'
const IMAGE_NAME = `ghcr.io/${REPOSITORY}`
const SITE_URL = 'https://xtimator.com'
const PENDING_RUN = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested'])

function releaseSha(env) {
  if (env.GITHUB_REPOSITORY?.toLowerCase() !== REPOSITORY) {
    throw new Error('Production release requires the Xtimator GitHub repository.')
  }
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('Manual production deployments require the main branch.')
  }
  if (!/^[a-f0-9]{40}$/.test(env.DEPLOY_SHA ?? '')) {
    throw new Error('Production release requires a full Git commit SHA.')
  }
  return env.DEPLOY_SHA
}

function requireToken(env, name) {
  const token = env[name]?.trim()
  if (!token) throw new Error(`${name} is required for production release.`)
  return token
}

async function request(http, url, label, { timeoutMs = 15_000, ...options } = {}) {
  try {
    return await http(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    throw new Error(`${label} request failed or timed out.`)
  }
}

async function discardBody(response) {
  await response.body?.cancel().catch(() => {})
}

async function readJson(response, label) {
  if (response.status !== 200) {
    await discardBody(response)
    throw new Error(`${label} returned HTTP ${response.status}.`)
  }
  try {
    return await response.json()
  } catch {
    throw new Error(`${label} did not return valid JSON.`)
  }
}

async function githubJson(http, token, path, label) {
  const response = await request(http, `${GITHUB_REPO_API}${path}`, label, {
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2026-03-10',
    },
    timeoutMs: 5000,
  })
  return readJson(response, label)
}

async function requireCurrentMain(http, token, sha) {
  const branch = await githubJson(http, token, '/branches/main', 'GitHub main branch')
  if (branch?.name !== MAIN || branch.commit?.sha !== sha) {
    throw new Error(`Commit ${sha} is not the current head of main.`)
  }
}

async function latestMainRun(http, token, sha, filename, label) {
  const query = new URLSearchParams({ branch: MAIN, event: 'push', head_sha: sha, per_page: '100' })
  const path = `/actions/workflows/${filename}/runs?${query}`
  const result = await githubJson(http, token, path, `GitHub ${label} runs`)
  if (!Array.isArray(result?.workflow_runs)) throw new Error(`GitHub ${label} response is missing workflow runs.`)

  const runs = result.workflow_runs.filter((run) => (
    run?.head_branch === MAIN && run.head_sha === sha && run.event === 'push' &&
    typeof run.head_repository?.full_name === 'string' && run.head_repository.full_name.toLowerCase() === REPOSITORY &&
    Number.isSafeInteger(run.run_number)
  ))
  runs.sort((a, b) => b.run_number - a.run_number)
  if (!runs.length) throw new Error(`${label} has no push run for ${sha} on main.`)
  return runs[0]
}

function requireSuccess(run, label) {
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    throw new Error(`${label} run #${run.run_number} has not completed successfully.`)
  }
}

export async function verifyReleaseChecks(env, { http = fetch, pause = delay, log = console.log } = {}) {
  const sha = releaseSha(env)
  requireToken(env, 'COOLIFY_TOKEN')
  const token = requireToken(env, 'GITHUB_TOKEN')

  await requireCurrentMain(http, token, sha)
  const test = await latestMainRun(http, token, sha, 'test.yml', 'Test')
  requireSuccess(test, 'Test')
  log(`Verified Test run #${test.run_number} for ${sha}.`)

  // At most 11 five-second requests with 25 seconds between them (~5 min).
  for (let attempt = 1; attempt <= 11; attempt += 1) {
    const scan = await latestMainRun(http, token, sha, 'gitleaks.yml', 'gitleaks')
    if (PENDING_RUN.has(scan.status)) {
      if (attempt === 11) break
      log(`Waiting for gitleaks run #${scan.run_number} (${scan.status}, attempt ${attempt}/11).`)
      await pause(25_000)
      continue
    }
    requireSuccess(scan, 'gitleaks')
    await requireCurrentMain(http, token, sha)
    log(`Verified gitleaks run #${scan.run_number} and current main for ${sha}.`)
    return
  }
  throw new Error('gitleaks did not finish within the release polling window.')
}

export async function queueDeployment(env, { http = fetch, log = console.log } = {}) {
  const sha = releaseSha(env)
  const token = requireToken(env, 'COOLIFY_TOKEN')
  const githubToken = requireToken(env, 'GITHUB_TOKEN')
  const appUrl = `${COOLIFY_API}/applications/${APP_UUID}`
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }

  // The image build may have taken long enough for main to change.
  await requireCurrentMain(http, githubToken, sha)
  const updated = await request(http, appUrl, 'Coolify application update', {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ docker_registry_image_tag: sha }),
  })
  await discardBody(updated)
  if (!updated.ok) throw new Error(`Coolify application update returned HTTP ${updated.status}.`)

  const readback = await request(http, appUrl, 'Coolify application readback', { headers, cache: 'no-store' })
  const app = await readJson(readback, 'Coolify application readback')
  if (app?.uuid !== APP_UUID || app.docker_registry_image_name !== IMAGE_NAME || app.docker_registry_image_tag !== sha) {
    throw new Error('Coolify application readback did not confirm the requested image and SHA.')
  }

  const deployed = await request(http, `${COOLIFY_API}/deploy?uuid=${APP_UUID}`, 'Coolify deployment trigger', {
    method: 'POST', headers,
  })
  await discardBody(deployed)
  if (!deployed.ok) throw new Error(`Coolify deployment trigger returned HTTP ${deployed.status}.`)
  log(`Coolify accepted the deployment request for ${sha}.`)
}

export function matchesDeployHealth(status, body, sha) {
  return status === 200 && body?.ok === true && body.db === 'ok' && body.storage === 'ok' &&
    body.commit === sha && (!Object.hasOwn(body, 'auth') || body.auth === 'ok')
}

export async function verifyRollout(env, { http = fetch, pause = delay, log = console.log } = {}) {
  const sha = releaseSha(env)
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const health = await request(http, `${SITE_URL}/api/health`, 'Production health', {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    }).catch(() => null)
    const body = health ? await readJson(health, 'Production health').catch(() => null) : null
    if (matchesDeployHealth(health?.status, body, sha)) {
      const sync = await request(http, `${SITE_URL}/api/inngest`, 'Inngest sync', {
        method: 'PUT', timeoutMs: 30_000,
      }).catch(() => null)
      if (sync) await discardBody(sync)
      if (sync?.status === 200) {
        log(`Verified production health and Inngest sync (HTTP 200) for ${sha}.`)
        return
      }
      log(`Inngest sync ${sync ? `returned HTTP ${sync.status}` : 'could not be reached'} (attempt ${attempt}/10).`)
    } else {
      log(`Waiting for healthy production commit ${sha} (health ${health?.status ?? 'unreachable'}, attempt ${attempt}/10).`)
    }
    if (attempt < 10) await pause(30_000)
  }
  throw new Error(`Could not verify production commit ${sha} and sync Inngest.`)
}

if (import.meta.main) {
  try {
    const command = process.argv[2]
    if (command === 'preflight') await verifyReleaseChecks(process.env)
    else if (command === 'deploy') await queueDeployment(process.env)
    else if (command === 'verify') await verifyRollout(process.env)
    else throw new Error('Expected a production release command: preflight, deploy, or verify.')
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
