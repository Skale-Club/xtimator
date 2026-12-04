import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const sourcePaths = [
  'app', 'components', 'hooks', 'lib', 'public', 'types', 'supabase/migrations',
  'Dockerfile', 'instrumentation.ts', 'next.config.ts', 'package.json', 'package-lock.json', 'proxy.ts',
]
const releaseNotes = 'docs/documentation/guides/updates.md'
const shaPattern = /^[a-f0-9]{40}$/

export function checkReleaseNotes(paths) {
  const changedProduct = paths.some((path) => sourcePaths.some(
    (source) => path === source || path.startsWith(`${source}/`),
  ))
  if (changedProduct && !paths.includes(releaseNotes)) {
    throw new Error(`Update ${releaseNotes} for this product release and review the affected guides.`)
  }
}

function documentationOrigin(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error('DOCUMENTATION_URL must be an HTTPS origin.')
  }
  return url
}

async function fetchRelease(url, http) {
  const response = await http(url, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Release check returned HTTP ${response.status} for ${url.pathname}.`)
  const data = await response.json()
  if (!shaPattern.test(data?.commit ?? '')) throw new Error(`Invalid release SHA from ${url.pathname}.`)
  return data.commit
}

export async function verifyDocumentationRelease(url, sha, { http = fetch, pause = delay } = {}) {
  const marker = new URL('/release.json', url)
  marker.searchParams.set('commit', sha)
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const published = await fetchRelease(marker, http).catch(() => null)
    if (published === sha) return
    if (attempt < 10) await pause(5_000)
  }
  throw new Error(`Documentation did not serve release ${sha} from ${marker.origin}.`)
}

async function checkRelease(url, sha, env) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(env.DOCUMENTATION_PAGES_PROJECT ?? '') ||
      !/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') ||
      !env.CLOUDFLARE_API_TOKEN?.trim()) {
    throw new Error('Configure the documentation Pages project, Cloudflare account and deployment token.')
  }

  const previous = await fetchRelease(new URL('/release.json', url), fetch)
  const changed = execFileSync('git', [
    'diff', '--name-only', '--no-renames', '-z', previous, sha, '--',
  ], { encoding: 'utf8' }).split('\0')
  checkReleaseNotes(changed)

  // Check the bootstrap site before activating links in the app.
  const homepage = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
  const html = await homepage.text()
  if (!homepage.ok || !html.includes('Xtimator Documentation')) {
    throw new Error('Publish the initial documentation site before enabling its production URL.')
  }
}

if (import.meta.main) {
  try {
    const env = process.env
    const sha = env.DEPLOY_SHA
    if (!shaPattern.test(sha ?? '')) throw new Error('DEPLOY_SHA must be a full Git commit SHA.')
    const url = documentationOrigin(env.DOCUMENTATION_URL)
    const command = process.argv[2]
    if (command === 'check') await checkRelease(url, sha, env)
    else if (command === 'verify') await verifyDocumentationRelease(url, sha)
    else throw new Error('Expected a documentation release command: check or verify.')
    console.log(`Documentation ${command} passed for ${sha}.`)
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
