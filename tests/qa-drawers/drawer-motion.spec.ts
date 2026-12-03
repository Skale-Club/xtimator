import { expect, test, type Locator, type Page } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/ui-explorer/drawer-motion.html')
  await expect(page.getByRole('button', { name: 'Open shared drawer', exact: true })).toBeVisible()
})

async function settled(dialog: Locator) {
  await expect.poll(() => dialog.evaluate(el => el.getAnimations().filter(a => a.playState === 'running').length)).toBe(0)
}

async function startDrag(page: Page, target: Locator, dy: number) {
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + dy, { steps: 6 })
}

async function openShared(page: Page, width = 390) {
  await page.setViewportSize({ width, height: 844 })
  await page.getByRole('button', { name: 'Open shared drawer', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Shared drawer', exact: true })
  await expect(dialog).toBeVisible()
  await settled(dialog)
  return dialog
}

test('phone drag tracks the pointer and springs back through intermediate positions', async ({ page }) => {
  const dialog = await openShared(page)
  await startDrag(page, dialog.getByTestId('sheet-grabber'), 64)
  await page.waitForTimeout(100) // A held release is a placement, not a flick.
  const dragged = (await dialog.boundingBox())!
  expect(dragged.y + dragged.height).toBeGreaterThan(894)
  const samples = dialog.evaluate(el => new Promise<number[]>(resolve => {
    const values: number[] = [], start = performance.now()
    const frame = () => {
      values.push(el.getBoundingClientRect().bottom - innerHeight)
      if (performance.now() - start < 400) requestAnimationFrame(frame)
      else resolve(values)
    }
    requestAnimationFrame(frame)
  }))
  await page.mouse.up()
  const values = await samples
  expect(values.some(v => v > 2 && v < 60)).toBe(true)
  expect(Math.abs(values.at(-1)!)).toBeLessThan(1)
  await expect(dialog).toBeVisible()
  expect(await page.evaluate(() => scrollY)).toBe(0)
})

test('resize stays bottom anchored and a held release preserves its height', async ({ page }) => {
  const dialog = await openShared(page)
  const before = (await dialog.boundingBox())!
  await startDrag(page, dialog.getByTestId('sheet-grabber'), -110)
  await page.waitForTimeout(100)
  await page.mouse.up()
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBeGreaterThan(before.height + 95)
  const after = (await dialog.boundingBox())!
  expect(Math.abs(after.y + after.height - 844)).toBeLessThan(1)
})

test('a blocked close returns smoothly and can be grabbed again before settling', async ({ page }) => {
  await page.getByLabel('Block closing').check()
  const dialog = await openShared(page)
  await startDrag(page, dialog.getByTestId('sheet-grabber'), 180)
  await page.mouse.up()
  await expect(dialog).toHaveAttribute('data-state', 'open')
  await page.waitForTimeout(32)
  const jump = await dialog.getByTestId('sheet-grabber').evaluate(el => {
    const sheet = el.closest('[role="dialog"]')!
    const box = el.getBoundingClientRect()
    const before = sheet.getBoundingClientRect().y
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 17, pointerType: 'mouse', button: 0, clientY: box.y + 8 }))
    const distance = Math.abs(sheet.getBoundingClientRect().y - before)
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 17 }))
    return distance
  })
  expect(jump).toBeLessThan(1)
  await expect.poll(async () => {
    const box = (await dialog.boundingBox())!
    return Math.abs(box.y + box.height - 844)
  }).toBeLessThan(1)
  await expect(dialog).toBeVisible()
})

test('X and Escape keep the exiting surface mounted until the slide finishes', async ({ page }) => {
  const dialog = await openShared(page)
  await dialog.getByRole('button', { name: 'Close shared drawer', exact: true }).click()
  await expect(dialog).toHaveAttribute('data-state', 'closed')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open shared drawer', exact: true })).toBeFocused()
  await page.getByRole('button', { name: 'Open shared drawer', exact: true }).click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('closing during entrance continues from the visible position without a jump', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Open shared drawer', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Shared drawer', exact: true })
  const distance = await dialog.evaluate(async el => {
    const before = el.getBoundingClientRect().y
    ;(el.querySelector('[data-sheet-close]') as HTMLButtonElement).click()
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    return Math.abs(el.getBoundingClientRect().y - before)
  })
  expect(distance).toBeLessThan(50)
  await expect(dialog).toHaveCount(0)
})

test('desktop card and side drawer animate their entrance and exit', async ({ page }) => {
  const dialog = await openShared(page, 1440)
  const box = (await dialog.boundingBox())!
  expect(Math.abs(box.x + box.width / 2 - 720)).toBeLessThan(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Open side drawer', exact: true }).click()
  const side = page.getByRole('dialog', { name: 'Side drawer', exact: true })
  await expect(side).toBeVisible()
  expect(await side.evaluate(el => getComputedStyle(el).animationName)).toBe('drawer-in')
  await settled(side)
  await side.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(side).toHaveAttribute('data-state', 'closed')
  await expect(side).toHaveCount(0)
})

test('bottom Sheet uses the same gesture and exit as shared dialogs', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Open item drawer', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Item drawer', exact: true })
  await settled(dialog)
  await startDrag(page, dialog.getByTestId('sheet-grabber'), 210)
  await page.mouse.up()
  await expect(dialog).toHaveCount(0)
})

test('reduced motion removes entrance, exit and spring delays', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const dialog = await openShared(page)
  expect(await dialog.evaluate(el => getComputedStyle(el).animationName)).toBe('none')
  await startDrag(page, dialog.getByTestId('sheet-grabber'), 35)
  await page.waitForTimeout(100)
  await page.mouse.up()
  await expect.poll(async () => {
    const box = (await dialog.boundingBox())!
    return Math.abs(box.y + box.height - 844)
  }).toBeLessThan(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('keyboard bounds and theme survive a resized drawer', async ({ page }) => {
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window)
    window.matchMedia = query => {
      const media = matchMedia(query)
      if (query === '(pointer: coarse)') Object.defineProperty(media, 'matches', { value: true })
      return media
    }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click()
  const dialog = await openShared(page)
  await startDrag(page, dialog.getByTestId('sheet-grabber'), -160)
  await page.waitForTimeout(100)
  await page.mouse.up()
  await dialog.getByPlaceholder('Keep this draft').fill('Keep this draft while opening the keyboard')
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, value: 360 })
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: 0 })
    viewport.dispatchEvent(new Event('resize'))
  })
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBeLessThanOrEqual(344)
  const box = (await dialog.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(361)
  await expect(dialog.getByPlaceholder('Keep this draft')).toHaveValue('Keep this draft while opening the keyboard')
})

test('chat preserves its draft while smoothly closing and reopening', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Open chat assistant', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Xtimator AI', exact: true })
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole('textbox', { name: 'Message', exact: true })
  await input.fill('Keep the fence estimate draft')
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBe(Math.round(844 * 0.85))
  await dialog.getByRole('button', { name: 'Minimize chat', exact: true }).click()
  await page.getByRole('button', { name: 'Open chat assistant', exact: true }).click()
  await expect(input).toHaveValue('Keep the fence estimate draft')
  await expect(dialog).toBeVisible()
  await page.waitForTimeout(400)
  await expect(dialog).toBeVisible()
})

test('the actual item editor keeps its fields and height throughout exit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Open actual item editor', exact: true }).click()
  const dialog = page.getByTestId('item-editor-sheet')
  await settled(dialog)
  const before = (await dialog.boundingBox())!
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog).toHaveAttribute('data-state', 'closed')
  expect(await dialog.locator('textarea, input').first().inputValue()).toBe('Motion check item')
  expect((await dialog.boundingBox())!.height).toBeGreaterThan(before.height - 1)
  await expect(dialog).toHaveCount(0)
})

test('desktop chat still moves, resizes and retains its chosen geometry and draft', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Open chat assistant', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Xtimator AI', exact: true })
  await expect.poll(() => dialog.evaluate(el => getComputedStyle(el).transform)).toBe('none')
  const before = (await dialog.boundingBox())!
  const header = (await dialog.locator('header h2').boundingBox())!
  await page.mouse.move(header.x + 20, header.y + 8)
  await page.mouse.down()
  await page.mouse.move(header.x - 80, header.y - 32, { steps: 6 })
  await page.mouse.up()
  const moved = (await dialog.boundingBox())!
  expect(moved.x).toBeLessThan(before.x - 90)
  const grip = (await dialog.getByRole('button', { name: 'Resize chat window', exact: true }).boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2 - 45, grip.y + grip.height / 2 - 35, { steps: 6 })
  await page.mouse.up()
  const resized = (await dialog.boundingBox())!
  expect(resized.width).toBeLessThan(moved.width - 35)
  const input = dialog.getByRole('textbox', { name: 'Message', exact: true })
  await input.fill('Keep the desktop draft')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Open chat assistant', exact: true }).click()
  await expect(input).toHaveValue('Keep the desktop draft')
  await expect.poll(() => dialog.evaluate(el => getComputedStyle(el).transform)).toBe('none')
  expect(await dialog.boundingBox()).toEqual(resized)
})

test('native body swipes expand and dismiss without stealing controls or inner scrolling', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'CDP dispatches native touch input to Chromium.')
  await page.setViewportSize({ width: 390, height: 844 })
  const client = await context.newCDPSession(page)
  async function touchDrag(target: Locator, dy: number) {
    const box = (await target.boundingBox())!
    const x = box.x + box.width * 0.65, y = box.y + box.height / 2
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= 8; step++) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy * step / 8 }] })
      await page.waitForTimeout(16)
    }
    await page.waitForTimeout(100)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const dialog = await openShared(page)
  const before = (await dialog.boundingBox())!
  await touchDrag(dialog.getByTestId('body-drag-target'), -110)
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBeGreaterThan(before.height + 90)
  // The same body pulls back through the natural-height floor and dismisses.
  await touchDrag(dialog.getByTestId('body-drag-target'), 290)
  await expect(dialog).toHaveCount(0)

  await page.getByLabel('Long content').check()
  await page.getByRole('button', { name: 'Open shared drawer', exact: true }).click()
  await settled(dialog)
  const body = dialog.locator('[data-sheet-body]')
  await body.evaluate(el => { el.scrollTop = 200 })
  const scrolledHeight = (await dialog.boundingBox())!.height
  const row = dialog.getByText('Scrollable content row 5', { exact: true })
  await touchDrag(row, 70)
  await expect(dialog).toHaveAttribute('data-state', 'open')
  expect(Math.abs((await dialog.boundingBox())!.height - scrolledHeight)).toBeLessThan(1)
  expect(await body.evaluate(el => el.scrollTop)).toBeLessThan(200)
  await body.evaluate(el => { el.scrollTop = 0 })
  const input = dialog.getByPlaceholder('Keep this draft')
  await input.fill('Touch controls still work')
  await expect(input).toHaveValue('Touch controls still work')

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Open chat assistant', exact: true }).click()
  const chat = page.getByRole('dialog', { name: 'Xtimator AI', exact: true })
  const inputDraft = chat.getByRole('textbox', { name: 'Message', exact: true })
  await inputDraft.fill('Preserve this chat body swipe draft')
  await page.waitForTimeout(350)
  await touchDrag(chat.getByText('Describe a job. Let’s build your estimate.', { exact: true }), 240)
  await expect(chat).toBeHidden()
  await page.getByRole('button', { name: 'Open chat assistant', exact: true }).click()
  await expect(inputDraft).toHaveValue('Preserve this chat body swipe draft')
})
