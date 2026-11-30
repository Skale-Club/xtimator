// Run with Node 24: node --conditions=react-server scripts/prelaunch/upload-browser-smoke.mts
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import * as nodeModule from 'node:module'
import type { ResolveFnOutput, ResolveHookContext } from 'node:module'
import { chromium, type Browser } from '@playwright/test'
import type { MintUploadTicketArgs } from '../../lib/storage/upload-ticket'

const repo = new URL('../../', import.meta.url)
const sourceRoot = new URL('lib/', repo).href
const exactBytes = 64_037
const sampleByte = 0x51
const companyId = '00000000-0000-4000-8000-000000000001'
const projectId = '00000000-0000-4000-8000-000000000002'
const checksumHeader = /^x-amz-(?:sdk-)?checksum-/i

// This script runs on Node 24, while the repository uses Node 20 declarations.
type Resolve = (specifier: string, context: ResolveHookContext) => ResolveFnOutput
const { registerHooks } = nodeModule as typeof nodeModule & {
  registerHooks(hooks: {
    resolve(specifier: string, context: ResolveHookContext, next: Resolve): ResolveFnOutput
  }): { deregister(): void }
}

type ReceivedUpload = { headers: IncomingHttpHeaders; body: Buffer }
let signedPath: string | undefined
const received: ReceivedUpload[] = []

const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
  if (request.method === 'GET' && request.url === '/') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; connect-src 'self'",
    })
    response.end('<!doctype html><html lang="en"><title>Upload smoke test</title>')
    return
  }
  if (request.method !== 'PUT' || !signedPath || request.url !== signedPath) {
    response.writeHead(404).end()
    return
  }

  const chunks: Buffer[] = []
  let bytes = 0
  request.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes > exactBytes) {
      request.destroy()
      return
    }
    chunks.push(chunk)
  })
  request.on('end', () => {
    received.push({ headers: request.headers, body: Buffer.concat(chunks) })
    response.writeHead(200).end()
  })
})

let browser: Browser | undefined
try {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`

  Object.assign(process.env, {
    STORAGE_PROVIDER: 's3',
    S3_ENDPOINT: origin,
    S3_REGION: 'auto',
    S3_ACCESS_KEY_ID: 'local-smoke-only',
    S3_SECRET_ACCESS_KEY: 'local-smoke-only-placeholder',
    S3_FORCE_PATH_STYLE: 'true',
    AWS_EC2_METADATA_DISABLED: 'true',
  })
  delete process.env.S3_PUBLIC_URL_BASE

  // Mirror the app's source resolution for this standalone Node entry point.
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const parent = context.parentURL
      if (parent?.startsWith(sourceRoot) && (specifier.startsWith('@/') || specifier.startsWith('.'))) {
        const url = specifier.startsWith('@/') ? new URL(specifier.slice(2), repo) : new URL(specifier, parent)
        const typescript = new URL(`${url.href}.ts`)
        return next(existsSync(typescript) ? typescript.href : url.href, context)
      }
      return next(specifier, context)
    },
  })
  const moduleUrl = new URL('lib/storage/upload-ticket.ts', repo).href
  const { mintUploadTicket }: typeof import('../../lib/storage/upload-ticket') =
    await import(moduleUrl).finally(() => hooks.deregister())

  const ticket = await mintUploadTicket({
    bucket: 'audio', companyId, projectId,
    contentType: 'audio/webm;codecs=opus',
    size: exactBytes,
    supabase: {} as MintUploadTicketArgs['supabase'],
  })
  assert.equal(ticket.strategy, 's3-presigned-put')
  assert.deepEqual(ticket.headers, { 'Content-Type': 'audio/webm' })
  const url = new URL(ticket.url)
  assert.equal(url.origin, origin)
  assert.equal(url.pathname, `/audio/${ticket.key}`)
  assert.ok(url.searchParams.get('X-Amz-Signature'))
  const signedHeaders = url.searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? []
  assert.ok(signedHeaders.includes('content-length'))
  assert.ok(signedHeaders.includes('content-type'))
  assert.ok(!signedHeaders.some((name) => checksumHeader.test(name)))
  assert.ok(!Array.from(url.searchParams.keys()).some((name) => checksumHeader.test(name)))
  signedPath = url.pathname + url.search

  const executablePath = chromium.executablePath()
  browser = await chromium.launch({
    ...(existsSync(executablePath) ? { executablePath } : { channel: 'chrome' }),
    headless: true,
    timeout: 12_000,
    args: ['--no-proxy-server', '--disable-background-networking', '--disable-quic', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', (route) => {
    const request = route.request()
    const allowed = (request.method() === 'GET' && request.url() === `${origin}/`) ||
      (request.method() === 'PUT' && request.url() === ticket.url)
    return allowed ? route.continue() : route.abort()
  })
  await context.routeWebSocket('**/*', (socket) => socket.close())

  const page = await context.newPage()
  const navigation = await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 10_000 })
  assert.equal(navigation?.status(), 200)
  const status = await page.evaluate(async ({ url, headers, size, value }) => {
    // A different Blob type proves the ticket supplies the wire Content-Type.
    const body = new Blob([new Uint8Array(size).fill(value)], { type: 'application/octet-stream' })
    const response = await fetch(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(8_000) })
    return response.status
  }, { url: ticket.url, headers: ticket.headers, size: exactBytes, value: sampleByte })

  assert.equal(status, 200)
  assert.equal(received.length, 1)
  const upload = received[0]
  assert.equal(upload.headers['content-length'], String(exactBytes))
  assert.equal(upload.headers['content-type'], 'audio/webm')
  assert.ok(!Object.keys(upload.headers).some((name) => checksumHeader.test(name)))
  assert.ok(upload.body.equals(Buffer.alloc(exactBytes, sampleByte)))
  console.log(`Chromium ${browser.version()}: signed ${exactBytes}-byte audio/webm PUT matched the headers and body at the local sink.`)
} finally {
  try {
    await browser?.close()
  } finally {
    server.closeAllConnections()
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
