import { expect, test, type BrowserContext, type Page, type Request, type Route } from '@playwright/test'

const preferenceCookie = 'academy_ui_lang'
const firstPage = '/dev/i18n'
const secondPage = '/dev/i18n/second'
const frameKey = 'xtimator:i18n-visible-frames'

type Language = 'en' | 'pt' | 'es'
type Frame = { probe: string; text: string; lang: string; path: string; phase?: string; requestLanguage?: string }

const copy = {
  field: { en: 'Company Name', pt: 'Nome da empresa', es: 'Nombre de la empresa' },
  home: { en: 'Dashboard', pt: 'Painel', es: 'Panel' },
  next: { en: 'Settings', pt: 'Configurações', es: 'Configuración' },
  'first-page': { en: 'Dashboard', pt: 'Painel', es: 'Panel' },
  'second-page': { en: 'Settings', pt: 'Configurações', es: 'Configuración' },
  'server-first-page': { en: 'Dashboard', pt: 'Painel', es: 'Panel' },
  'server-second-page': { en: 'Settings', pt: 'Configurações', es: 'Configuración' },
  dialog: { en: 'Edit', pt: 'Editar', es: 'Editar' },
  toast: { en: 'Saved', pt: 'Salvo', es: 'Guardado' },
  theme: { en: 'Theme', pt: 'Tema', es: 'Tema' },
  'copy-url': { en: 'Copy URL', pt: 'Copiar URL', es: 'Copiar URL' },
} satisfies Record<string, Record<Language, string>>

const languages = { en: 'English', pt: 'Português', es: 'Español' }

async function watchVisibleFrames(page: Page, includeServer = false) {
  await page.addInitScript(({ storageKey, includeServer }) => {
    const frames: Frame[] = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')
    const visited = new Set(frames.map(frame => JSON.stringify(frame)))

    function visible(element: HTMLElement) {
      const bounds = element.getBoundingClientRect()
      if (bounds.width === 0 || bounds.height === 0) return false
      if (bounds.bottom <= 0 || bounds.right <= 0 || bounds.top >= innerHeight || bounds.left >= innerWidth) return false
      for (let current: HTMLElement | null = element; current; current = current.parentElement) {
        const style = getComputedStyle(current)
        if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false
      }
      return true
    }

    let lastMutation = performance.now()
    new MutationObserver(() => { lastMutation = performance.now() }).observe(document, {
      subtree: true, childList: true, characterData: true, attributes: true,
    })

    function sample(now: number) {
      // Retain frames throughout CSS transitions triggered by the DOM change.
      if (now - lastMutation < 1000) {
        let changed = false
        const probes = document.querySelectorAll<HTMLElement>(
          includeServer ? '[data-i18n-probe], [data-i18n-server-probe]' : '[data-i18n-probe]',
        )
        for (const element of probes) {
          if (!visible(element)) continue
          const frame = {
            probe: element.dataset.i18nProbe ?? `server-${element.dataset.i18nServerProbe}`,
            text: element.innerText.trim(),
            lang: document.documentElement.lang,
            path: location.pathname,
            phase: document.documentElement.dataset.testPhase,
            requestLanguage: element.dataset.requestLanguage,
          }
          const fingerprint = JSON.stringify(frame)
          if (visited.has(fingerprint)) continue
          visited.add(fingerprint)
          frames.push(frame)
          changed = true
        }
        if (changed) sessionStorage.setItem(storageKey, JSON.stringify(frames))
      }
      requestAnimationFrame(sample)
    }

    requestAnimationFrame(sample)
  }, { storageKey: frameKey, includeServer })
}

async function frames(page: Page): Promise<Frame[]> {
  return page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? '[]'), frameKey)
}

async function waitForFrame(page: Page, probe: keyof typeof copy, language: Language) {
  await expect.poll(() => frames(page)).toEqual(expect.arrayContaining([
    expect.objectContaining({ probe, lang: language, text: copy[probe][language] }),
  ]))
}

async function setCookie(context: BrowserContext, origin: string, language: Language) {
  await context.addCookies([{ name: preferenceCookie, value: language, url: origin }])
}

async function delayScripts(page: Page) {
  let resume!: () => void
  const hold = new Promise<void>(resolve => { resume = resolve })
  await page.route('**/_next/static/**', async (route: Route) => {
    if (route.request().resourceType() === 'script') await hold
    await route.continue()
  })
  return resume
}

async function chooseLanguage(page: Page, from: Language, to: Language) {
  const control = page.getByRole('button', { name: `${from === 'en' ? 'Language' : 'Idioma'}: ${languages[from]}` })
  await control.click()
  await page.getByRole('menuitem', { name: languages[to], exact: true }).click()
}

for (const language of ['pt', 'es'] as const) {
  test(`returns localized HTML for ${language} without scripts`, async ({ request }) => {
    const response = await request.get(firstPage, { headers: { Cookie: `${preferenceCookie}=${language}` } })
    expect(response.ok()).toBe(true)
    const content = await response.text()
    expect(content).toContain(`<html lang="${language}"`)
    expect(content).toMatch(new RegExp(`data-i18n-probe="first-page"[^>]*>${copy['first-page'][language]}<`))
    expect(content).not.toContain('data-ui-language-bootstrap')
  })

  test(`keeps the first and subsequent visible frames in ${language} with translation unavailable`, async ({ page, context, baseURL }) => {
    const other = language === 'pt' ? 'es' : 'pt'
    await setCookie(context, baseURL!, language)
    await watchVisibleFrames(page)
    // A stale localStorage value must not win over a request with a valid cookie.
    await page.addInitScript(value => localStorage.setItem('language', value), other)
    let translateRequests = 0
    await page.route('**/api/translate', route => {
      translateRequests++
      return route.fulfill({ status: 503 })
    })

    const resume = await delayScripts(page)
    try {
      await page.goto(firstPage, { waitUntil: 'commit' })
      await expect(page.getByRole('heading', { name: copy['first-page'][language] })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('lang', language)
      await expect(page.getByTestId('i18n-fixture')).not.toHaveAttribute('data-hydrated', 'true')
    } finally {
      resume()
    }

    await expect(page.getByTestId('i18n-fixture')).toHaveAttribute('data-hydrated', 'true')
    await waitForFrame(page, 'first-page', language)
    await page.getByTestId('fixture-dialog').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await waitForFrame(page, 'dialog', language)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
    await page.getByTestId('fixture-toast').click()
    await waitForFrame(page, 'toast', language)

    const input = page.getByTestId('fixture-draft')
    await input.fill('Carter Home Services')
    if (test.info().project.name === 'desktop-chromium') {
      await page.getByTestId('fixture-next').hover()
    }
    await page.getByTestId('fixture-next').click()
    await expect(page).toHaveURL(new RegExp(`${secondPage}$`))
    await waitForFrame(page, 'second-page', language)
    await expect(input).toHaveValue('Carter Home Services')
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`${firstPage}$`))
    await expect(input).toHaveValue('Carter Home Services')

    const beforeSwitch = await frames(page)
    expect(beforeSwitch.filter(frame => frame.text !== copy[frame.probe as keyof typeof copy][language] || frame.lang !== language)).toEqual([])

    await chooseLanguage(page, language, other)
    await expect(page.locator('html')).toHaveAttribute('lang', other)
    await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', other)
    await expect(input).toHaveValue('Carter Home Services')
    await expect(page.getByTestId('fixture-document')).toHaveText('Estimate')
    await expect(page.getByTestId('fixture-document')).toHaveAttribute('lang', 'en')
    await waitForFrame(page, 'first-page', other)
    expect((await frames(page)).filter(frame => frame.text === copy[frame.probe as keyof typeof copy].en)).toEqual([])
    expect(translateRequests).toBe(0)
  })

  test(`migrates a localStorage-only ${language} preference before displaying app text`, async ({ page, context, baseURL }) => {
    await watchVisibleFrames(page)
    await page.addInitScript(value => localStorage.setItem('language', value), language)
    await page.goto(firstPage, { waitUntil: 'commit' })
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', language)
    await waitForFrame(page, 'first-page', language)
    expect((await context.cookies(baseURL!)).find(cookie => cookie.name === preferenceCookie)?.value).toBe(language)
    const observed = await frames(page)
    expect(observed.filter(frame => frame.text !== copy[frame.probe as keyof typeof copy][language] || frame.lang !== language)).toEqual([])
  })
}

test('reveals a legacy preference without reloading when cookies are blocked', async ({ page, context, baseURL }) => {
  await watchVisibleFrames(page)
  await page.addInitScript(() => {
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => '', set: () => {} })
    localStorage.setItem('language', 'pt')
  })
  let navigations = 0
  page.on('request', request => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === firstPage) navigations++
  })
  await page.goto(firstPage, { waitUntil: 'commit' })
  await waitForFrame(page, 'first-page', 'pt')
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt')
  expect(navigations).toBe(1)
  expect((await context.cookies(baseURL!)).some(cookie => cookie.name === preferenceCookie)).toBe(false)
  expect((await frames(page)).filter(frame => frame.lang !== 'pt' || frame.text !== copy[frame.probe as keyof typeof copy].pt)).toEqual([])
})

test('synchronizes an app language choice across tabs while keeping the draft', async ({ page, context, baseURL }) => {
  await setCookie(context, baseURL!, 'pt')
  await page.goto(firstPage)
  await expect(page.getByTestId('i18n-fixture')).toHaveAttribute('data-hydrated', 'true')
  const input = page.getByTestId('fixture-draft')
  await input.fill('Carter Home Services')
  await input.focus()

  const otherTab = await context.newPage()
  if (process.env.PLAYWRIGHT_I18N_PRODUCTION === '1') {
    await otherTab.addInitScript(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && key === 'language') throw new DOMException('Storage is unavailable', 'SecurityError')
        write.call(this, key, value)
      }
    })
  }
  await otherTab.goto(firstPage)
  await expect(otherTab.getByTestId('i18n-fixture')).toHaveAttribute('data-hydrated', 'true')
  await chooseLanguage(otherTab, 'pt', 'es')
  await expect(otherTab.locator('[data-request-language]')).toHaveAttribute('data-request-language', 'es')
  await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  await otherTab.close()
  await page.bringToFront()

  await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', 'es')
  await expect(input).toHaveValue('Carter Home Services')
  await expect(input).toBeFocused()
})

function isFlight(request: Request, pathname: string) {
  return new URL(request.url()).pathname === pathname && request.headers().rsc === '1'
}

function isPrefetch(request: Request) {
  const headers = request.headers()
  return headers['next-router-prefetch'] === '1' || 'next-router-segment-prefetch' in headers
}

test.describe('production prefetch', () => {
  test.skip(process.env.PLAYWRIGHT_I18N_PRODUCTION !== '1', 'Requires the isolated production Next server.')

  test('discards a prefetched Portuguese server page before Spanish navigation', async ({ page, context, baseURL }) => {
    await setCookie(context, baseURL!, 'pt')
    await watchVisibleFrames(page, true)
    const matchesSecondPage = (url: URL) => url.pathname === secondPage
    const deliverFullPrefetch = async (route: Route) => {
      const request = route.request()
      if (!isFlight(request, secondPage) || isPrefetch(request)) {
        await route.continue()
        return
      }
      // A speculative stream can stop after its headers, leaving no body for
      // Playwright to inspect. Deliver the complete, real server response to
      // the Link's prefetch before exercising the unmodified navigation.
      const response = await route.fetch()
      await route.fulfill({ response, body: await response.body() })
    }
    await page.route(matchesSecondPage, deliverFullPrefetch)
    // Next decides when (and whether) to prefetch; a missed prefetch fails this
    // attempt in 20s instead of the 90s test budget, and CI retries it.
    const prefetchWait = { timeout: 20_000 }
    const prefetchTree = page.waitForResponse(response => {
      const request = response.request()
      return isFlight(request, secondPage) && isPrefetch(request)
    }, prefetchWait)
    const prefetchPage = page.waitForResponse(async response => {
      const request = response.request()
      if (!isFlight(request, secondPage) || isPrefetch(request) || !response.ok()) return false
      // Next can cancel a speculative Flight while the same Link schedules
      // another. Only a complete response can seed the prefetched page.
      const body = await response.text().catch(() => '')
      return body.includes('"data-request-language":"pt"')
    }, prefetchWait)
    await page.goto(firstPage)
    await expect(page.getByTestId('i18n-fixture')).toHaveAttribute('data-hydrated', 'true')
    expect((await prefetchTree).ok()).toBe(true)
    const prefetched = await prefetchPage
    expect(prefetched.ok()).toBe(true)
    expect(prefetched.headers()['content-type']).toContain('text/x-component')
    await expect(page).toHaveURL(new RegExp(`${firstPage}$`))
    await page.unroute(matchesSecondPage, deliverFullPrefetch)

    const input = page.getByTestId('fixture-draft')
    await input.fill('Carter Home Services')
    await chooseLanguage(page, 'pt', 'es')
    await page.getByTestId('fixture-next').click()
    await expect(page).toHaveURL(new RegExp(`${secondPage}$`))
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
    await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', 'es')
    await waitForFrame(page, 'server-second-page', 'es')
    expect((await frames(page)).filter(frame => (
      frame.path === secondPage && (
        frame.lang !== 'es' ||
        frame.text !== copy[frame.probe as keyof typeof copy].es ||
        (frame.requestLanguage !== undefined && frame.requestLanguage !== 'es')
      )
    ))).toEqual([])
    await expect(input).toHaveValue('Carter Home Services')
  })

  test('keeps a blocked-cookie visitor’s visible copy in the browser locale', async ({ page }) => {
    await watchVisibleFrames(page, true)
    await page.addInitScript(() => {
      Object.defineProperty(document, 'cookie', { configurable: true, get: () => '', set: () => {} })
      localStorage.setItem('language', 'pt')
    })
    await page.goto(firstPage, { waitUntil: 'commit' })
    await waitForFrame(page, 'first-page', 'pt')
    await waitForFrame(page, 'theme', 'pt')
    await waitForFrame(page, 'copy-url', 'pt')
    await expect(page.getByRole('button', { name: copy['copy-url'].pt })).toBeVisible()
    await expect(page.getByTestId('fixture-theme-help')).toHaveText('Vale apenas para este dispositivo.')
    await page.getByTestId('fixture-next').click()
    await expect(page).toHaveURL(new RegExp(`${secondPage}$`))
    await waitForFrame(page, 'second-page', 'pt')
    expect((await frames(page)).filter(frame => (
      frame.lang !== 'pt' || frame.text !== copy[frame.probe as keyof typeof copy].pt
    ))).toEqual([])
    // This diagnostic records the incoming request, which cannot see localStorage.
    await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', 'en')
  })

  test('keeps the last choice through an older in-flight RSC response and Back/Forward', async ({ page, context, baseURL }) => {
    await setCookie(context, baseURL!, 'pt')
    await watchVisibleFrames(page, true)
    await page.goto(firstPage)
    await expect(page.getByTestId('i18n-fixture')).toHaveAttribute('data-hydrated', 'true')
    await page.getByTestId('fixture-next').click()
    await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', 'pt')
    await expect(page).toHaveURL(new RegExp(`${secondPage}$`))
    const input = page.getByTestId('fixture-draft')
    await input.fill('Carter Home Services')

    const release = Promise.withResolvers<void>()
    let pausedBody = ''
    await page.route(url => url.pathname === secondPage, async route => {
      const request = route.request()
      if (pausedBody || !isFlight(request, secondPage) || isPrefetch(request)) {
        await route.continue()
        return
      }
      const response = await route.fetch()
      const body = await response.text()
      if (!pausedBody && body.includes('"data-request-language":"es"')) {
        pausedBody = body
        await release.promise
      }
      await route.fulfill({ response })
    })

    try {
      await chooseLanguage(page, 'pt', 'es')
      await expect.poll(() => pausedBody).toContain('"data-request-language":"es"')
      await chooseLanguage(page, 'es', 'en')
      await chooseLanguage(page, 'en', 'pt')
      await expect(page.locator('html')).toHaveAttribute('lang', 'pt')
      await page.evaluate(() => { document.documentElement.dataset.testPhase = 'last-choice' })
      await page.goBack({ waitUntil: 'commit' })
      await expect(page).toHaveURL(new RegExp(`${firstPage}$`))
    } finally {
      release.resolve()
    }

    await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', 'pt')
    await page.goForward({ waitUntil: 'commit' })
    await expect(page).toHaveURL(new RegExp(`${secondPage}$`))
    await expect(page.locator('[data-request-language]')).toHaveAttribute('data-request-language', 'pt')
    await expect.poll(() => frames(page)).toEqual(expect.arrayContaining([
      expect.objectContaining({ probe: 'server-second-page', lang: 'pt', phase: 'last-choice', text: copy['server-second-page'].pt }),
    ]))
    expect((await frames(page)).filter(frame => (
      frame.phase === 'last-choice' && (frame.lang !== 'pt' || frame.text !== copy[frame.probe as keyof typeof copy].pt)
    ))).toEqual([])
    await expect(input).toHaveValue('Carter Home Services')
  })
})
