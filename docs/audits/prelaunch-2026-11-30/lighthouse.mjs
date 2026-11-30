import fs from 'node:fs'
import lighthouse from 'lighthouse'
import { launch } from 'chrome-launcher'

const chrome = await launch({ chromeFlags: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] })
const rows = []
try {
  for (const [name, url] of [['home', 'https://xtimator.com'], ['login', 'https://xtimator.com/login'], ['industry', 'https://xtimator.com/industries/general-contractors']]) {
    const result = await lighthouse(url, { port: chrome.port, output: 'json', onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'], logLevel: 'error' })
    fs.writeFileSync(new URL(`./lighthouse-${name}.json`, import.meta.url), JSON.stringify(result.lhr))
    const failedAudits = Object.entries(result.lhr.audits).filter(([, a]) => a.score !== null && a.score < 1 && !['manual', 'notApplicable', 'informative'].includes(a.scoreDisplayMode)).map(([id, a]) => ({ id, title: a.title, score: a.score, displayValue: a.displayValue }))
    const row = { name, url, runtimeError: result.lhr.runtimeError, scores: Object.fromEntries(Object.entries(result.lhr.categories).map(([k, v]) => [k, Math.round(v.score * 100)])), metrics: Object.fromEntries(['largest-contentful-paint', 'first-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index'].map(k => [k, result.lhr.audits[k]?.displayValue])), failedAudits }
    rows.push(row)
    console.log(JSON.stringify(row))
  }
} finally { try { await chrome.kill() } catch {} }
fs.writeFileSync(new URL('./lighthouse-summary.json', import.meta.url), JSON.stringify({ checkedAt: new Date().toISOString(), profile: 'Lighthouse default mobile lab', rows }, null, 2))
