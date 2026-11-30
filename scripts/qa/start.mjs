import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { QA_APP_ORIGIN } from '../../tests/qa/fixtures/development.ts'
import { startHttpsFront } from './https-front.mjs'
import { startProviders } from './providers.mjs'
import { loadQaRuntimeEnvironment } from './runtime-environment.mjs'
import { assertStandaloneSharp } from './standalone-sharp.mjs'
import { readQaTls } from './tls.mjs'

const { env, systemEnv } = loadQaRuntimeEnvironment(process.env)
const tls = readQaTls()
env.NODE_EXTRA_CA_CERTS = tls.certificatePath
const upstream = new URL(env.INNGEST_SERVE_HOST)
mkdirSync('qa-results', { recursive: true })

const shutdown = new AbortController()
const children = new Set()
let providers
let front

function stop(code = 0) {
  if (shutdown.signal.aborted) return
  shutdown.abort()
  for (const child of children) child.kill('SIGTERM')
  void front?.close()
  providers?.close()
  providers?.closeAllConnections()
  process.exitCode = code
}

function launch(binary, args, childEnv, label, { oneShot = false } = {}) {
  shutdown.signal.throwIfAborted()
  const child = spawn(binary, args, { env: childEnv, stdio: 'inherit' })
  children.add(child)
  return new Promise((complete, reject) => {
    child.once('error', () => {
      children.delete(child)
      reject(new Error(`Could not start QA ${label}`))
    })
    child.once('exit', (code, signal) => {
      children.delete(child)
      if (shutdown.signal.aborted || (oneShot && code === 0)) complete()
      else reject(new Error(`QA ${label} exited (${code ?? signal})`))
    })
  })
}

function fail(error) {
  if (!shutdown.signal.aborted) {
    console.error(error.message)
    stop(1)
  }
}

async function waitForStandalone() {
  const readyBy = Date.now() + 60_000
  while (Date.now() < readyBy) {
    shutdown.signal.throwIfAborted()
    try {
      const response = await fetch(new URL('/api/health?quick=1', upstream), {
        redirect: 'manual',
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(2_000)]),
      })
      await response.body?.cancel()
      if (response.status === 200) return
    } catch {
      // The fixed loopback port might not be listening yet.
    }
    await delay(500, undefined, { signal: shutdown.signal })
  }
  throw new Error('QA standalone health check did not return HTTP 200')
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop())

try {
  providers = await startProviders()
  shutdown.signal.throwIfAborted()
  await launch(process.execPath, ['node_modules/next/dist/bin/next', 'build'], env, 'production build', { oneShot: true })
  shutdown.signal.throwIfAborted()

  const standalone = resolve('.next/standalone/server.js')
  if (!existsSync(standalone)) throw new Error('QA requires a standalone Next.js build')
  await assertStandaloneSharp(dirname(standalone), { env: systemEnv, signal: shutdown.signal })
  console.log('Verified QA standalone native Sharp WebP resize.')
  for (const path of ['public', '.next/static']) {
    cpSync(path, resolve(dirname(standalone), path), { recursive: true, force: true })
  }

  void launch(process.execPath, [standalone], {
    ...env, HOSTNAME: upstream.hostname, PORT: upstream.port,
  }, 'standalone server').catch(fail)
  await waitForStandalone()

  void launch(process.platform === 'win32' ? process.execPath : resolve('node_modules/.bin/inngest-cli'),
    [...(process.platform === 'win32' ? ['node_modules/inngest-cli/bin/inngest'] : []), 'dev', '--host', '127.0.0.1', '--no-discovery', '-u', new URL('/api/inngest', upstream).href],
    { ...systemEnv, INNGEST_DEV: '1', DO_NOT_TRACK: '1' }, 'Inngest dev server').catch(fail)

  front = await startHttpsFront({ tls, publicOrigin: QA_APP_ORIGIN, upstreamOrigin: upstream.origin })
  if (shutdown.signal.aborted) await front.close()
} catch (error) {
  fail(error)
} finally {
  // A signal can arrive while the local fixture server is still binding.
  if (shutdown.signal.aborted && providers?.listening) {
    providers.close()
    providers.closeAllConnections()
  }
}
