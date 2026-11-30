import fs from 'node:fs'

const base = 'https://xtimator.com'
const rows = []
const headerNames = ['cache-control', 'strict-transport-security', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy', 'content-security-policy', 'content-security-policy-report-only', 'x-robots-tag']
for (const path of ['/', '/login', '/privacy-policy', '/terms-of-service', '/demo/entry', '/industries', '/blog', '/robots.txt', '/sitemap.xml', '/api/health', '/api/auth/config', '/api/auth/session', '/api/dev/login', '/dashboard', '/admin', '/estimate/prelaunch-invalid-token', '/api/inngest']) {
  const started = Date.now()
  try {
    const r = await fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(20000) })
    const body = await r.text()
    rows.push({ path, method: 'GET', status: r.status, ms: Date.now() - started, location: r.headers.get('location'), headers: Object.fromEntries(headerNames.map(k => [k, r.headers.get(k)])), ...(path === '/api/health' ? { health: JSON.parse(body) } : {}), ...(path === '/api/auth/config' ? { configKeys: Object.keys(JSON.parse(body)) } : {}) })
  } catch (e) { rows.push({ path, method: 'GET', error: e.name }) }
}
for (const path of ['/api/webhooks/stripe', '/api/webhooks/whatsapp', '/api/webhooks/twilio', '/api/blog/telegram/webhook', '/api/inngest']) {
  for (const forged of [false, true]) {
    const headers = { 'content-type': 'application/json' }
    if (forged) Object.assign(headers, { 'stripe-signature': 't=1,v1=invalid', 'x-hub-signature-256': 'sha256=invalid', 'x-twilio-signature': 'invalid', 'x-telegram-bot-api-secret-token': 'invalid', 'x-inngest-signature': 't=1&s=invalid' })
    try {
      const r = await fetch(base + path, { method: 'POST', headers, body: '{}', redirect: 'manual', signal: AbortSignal.timeout(20000) })
      await r.arrayBuffer()
      rows.push({ path, method: 'POST', forged, status: r.status, passed: [400, 401, 403].includes(r.status) })
    } catch (e) { rows.push({ path, method: 'POST', forged, error: e.name }) }
  }
}
fs.writeFileSync(new URL('./public-probes.json', import.meta.url), JSON.stringify({ checkedAt: new Date().toISOString(), rows }, null, 2))
for (const r of rows) console.log(JSON.stringify({ path: r.path, method: r.method, forged: r.forged, status: r.status, error: r.error, health: r.health, location: r.location, cache: r.headers?.['cache-control'] }))
