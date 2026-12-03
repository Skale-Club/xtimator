import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ENGLISH_STATIC_ROUTE_PATTERN } from '@/lib/i18n/locale-config'

const rootPage = readFileSync(resolve(process.cwd(), 'app/page.tsx'), 'utf8')
const rootLayout = readFileSync(resolve(process.cwd(), 'app/layout.tsx'), 'utf8')
const navAuth = readFileSync(
  resolve(process.cwd(), 'components/landing/top-nav-auth.tsx'),
  'utf8',
)
const landingPage = readFileSync(
  resolve(process.cwd(), 'components/landing/landing-page.tsx'),
  'utf8',
)

describe('anonymous homepage rendering', () => {
  it('does not read request-bound Supabase auth in the homepage server component', () => {
    expect(rootPage).not.toContain('@/lib/supabase/server')
    expect(rootPage).not.toContain('auth.getUser')
    expect(rootPage).not.toContain('auth.getClaims')
  })

  it('derives landing content from one resolved branding snapshot', () => {
    expect(rootPage.match(/\bgetBranding\(\)/g)).toHaveLength(1)
    expect(rootPage).not.toContain('getLandingContent')
    expect(rootPage).toContain('const landingContent = branding.landingContent')
  })

  it('defers database-backed landing media resolution until runtime', () => {
    expect(rootPage).toContain("export const dynamic = 'force-dynamic'")
    expect(rootPage).not.toContain('export const revalidate')
  })

  it('reads the UI preference without adding a theme or auth cookie dependency in the root', () => {
    expect(rootLayout).toContain('readRequestUiLanguage()')
    expect(rootLayout).not.toContain('readThemeCookie')
    expect(rootLayout).not.toContain('next/headers')
  })

  it.each([
    ['/blog/a-post', 'app/blog/layout.tsx', 'app/blog/[slug]/page.tsx', 600],
    ['/blog', 'app/blog/layout.tsx', 'app/blog/page.tsx', 300],
    ['/industries/painting', 'app/industries/layout.tsx', null, null],
    ['/privacy-policy', 'app/privacy-policy/page.tsx', 'app/privacy-policy/page.tsx', 3600],
    ['/terms-of-service', 'app/terms-of-service/page.tsx', 'app/terms-of-service/page.tsx', 3600],
  ] as const)('preserves the shared cache for the English page %s', (pathname, segment, page, seconds) => {
    expect(ENGLISH_STATIC_ROUTE_PATTERN.test(pathname)).toBe(true)
    expect(readFileSync(resolve(process.cwd(), segment), 'utf8')).toContain("export const dynamic = 'force-static'")
    if (page) {
      expect(readFileSync(resolve(process.cwd(), page), 'utf8')).toContain(`export const revalidate = ${seconds}`)
    }
  })

  it('enhances the navigation with browser-side auth state', () => {
    expect(navAuth).toContain('@/lib/supabase/client')
    expect(navAuth).toContain('auth.getUser')
    expect(navAuth).toContain('onAuthStateChange')
  })

  it('keeps query-string auth handling out of the static-render bailout path', () => {
    expect(landingPage).not.toContain('useSearchParams')
    expect(landingPage).toContain('new URLSearchParams(window.location.search)')
  })
})
