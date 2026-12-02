import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
const variant = read('app/globals.css').match(/@custom-variant dark \(&(.+)\);/)?.[1] ?? ''

/** Does a `dark:` utility apply to the element with id="x"? */
function isDark(html: string): boolean {
  document.body.innerHTML = html
  return document.getElementById('x')!.matches(`*${variant}`)
}

describe('dark: variant', () => {
  it('is defined in globals.css, so it never falls back to the device theme', () => {
    expect(variant).not.toBe('')
    expect(variant).not.toContain('prefers-color-scheme')
  })

  it.each([
    ['dark app', '<div class="dark"><p id="x"></p></div>', true],
    ['light app', '<div class="light"><p id="x"></p></div>', false],
    ['admin in a light app', '<div class="light"><div data-theme="admin-dark"><p id="x"></p></div></div>', true],
    ['auth in a light app', '<div class="light"><div data-theme="dark-auth" id="x"></div></div>', true],
    ['public page in a dark app', '<div class="dark"><div data-theme="light"><p id="x"></p></div></div>', false],
    ['paper in a dark app', '<div class="dark"><div data-scheme="light"><p id="x"></p></div></div>', false],
    ['the paper element itself', '<div class="dark"><div data-scheme="light" id="x"></div></div>', false],
  ])('%s', (_name, html, expected) => {
    expect(isDark(html)).toBe(expected)
  })

  it.each([
    ['components/workspace/estimate/estimate-document.tsx', 1],
    ['components/workspace/estimate/paginated-preview.tsx', 2],
    ['components/share/estimate-document-modern.tsx', 1],
    ['components/workspace/change-orders/change-order-editor.tsx', 1],
  ])('%s marks its white paper as light', (path, count) => {
    expect(read(path).split('data-scheme="light"').length - 1).toBe(count)
  })
})
