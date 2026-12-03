import { expect, test } from './test'
import { createQaFixture } from './fixtures/tenant'

test('[QA:EDITOR-MOBILE-NAVIGATION] keeps main navigation visible beside the estimate', async ({ page, baseURL }) => {
  const fixture = createQaFixture(baseURL!)
  try {
    await fixture.seed()
    await page.context().addCookies(fixture.cookies())
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/projects/${fixture.projectId}`)
    const nav = page.getByTestId('bottom-nav')
    const dock = page.getByTestId('editor-dock')
    const dockMount = page.locator('[data-editor-dock]')
    const contentMount = page.locator('[data-editor-content]')

    await expect(nav).toBeHidden()
    await expect(dock).toBeVisible()
    await expect(dockMount).toHaveCSS('position', 'sticky')
    await expect(dockMount).toHaveCSS('bottom', '0px')
    const desktopContent = (await contentMount.boundingBox())!
    const desktopDock = (await dock.boundingBox())!
    expect(desktopDock.y).toBeGreaterThan(desktopContent.y)
    expect(await dockMount.evaluate((element) => {
      const content = element.parentElement?.querySelector('[data-editor-content]')
      return content ? Boolean(element.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_PRECEDING) : false
    })).toBe(true)

    await page.setViewportSize({ width: 390, height: 844 })
    await expect(dockMount).toHaveCSS('position', 'static')
    await expect(nav).toBeVisible()
    await expect(dock).toBeVisible()
    const content = (await page.locator('[data-editor-content]').boundingBox())!
    const toolbar = (await dock.boundingBox())!
    expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(content.y + 1)
    for (const end of [false, true]) {
      await page.locator('[data-shell="main"]').evaluate((main, end) => { main.scrollTop = end ? main.scrollHeight : 0 }, end)
      const navigation = (await nav.boundingBox())!
      expect(navigation.y + navigation.height).toBeLessThanOrEqual(845)
      expect(navigation.y).toBeGreaterThan(0)
    }
    await nav.getByRole('link', { name: 'Clients', exact: true }).click()
    await expect(page).toHaveURL(/\/clients$/)
    await expect(nav).toBeVisible()
  } finally {
    try { await page.close() } finally { await fixture.cleanup() }
  }
})
