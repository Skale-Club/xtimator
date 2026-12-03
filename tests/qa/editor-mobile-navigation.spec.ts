import { expect, test } from './test'
import { createQaFixture } from './fixtures/tenant'

test('[QA:EDITOR-MOBILE-NAVIGATION] keeps main navigation visible beside the estimate', async ({ page, baseURL }) => {
  const fixture = createQaFixture(baseURL!)
  try {
    await fixture.seed()
    await page.context().addCookies(fixture.cookies())
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/projects/${fixture.projectId}`)
    const nav = page.getByTestId('bottom-nav')
    const dock = page.getByTestId('editor-dock')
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
