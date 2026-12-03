import { describe, expect, it, vi } from 'vitest'
import { uiLanguageBootstrapScript } from '@/lib/i18n/locale-bootstrap'

function runBootstrap({
  stored,
  existing = '',
  cookiesBlocked = false,
  pathname = '/dashboard',
}: {
  stored: string
  existing?: string
  cookiesBlocked?: boolean
  pathname?: string
}) {
  let cookie = existing
  const reload = vi.fn()
  const setAttribute = vi.fn()
  const getItem = vi.fn(() => stored)
  const fakeDocument = {
    documentElement: { setAttribute },
    get cookie() { return cookie },
    set cookie(value) { if (!cookiesBlocked) cookie = value.split(';')[0] },
  }
  const location = { pathname, protocol: 'https:', reload }
  new Function('location', 'document', 'localStorage', uiLanguageBootstrapScript)(
    location, fakeDocument, { getItem },
  )
  return { cookie, reload, setAttribute, getItem }
}

describe('before-paint locale bootstrap', () => {
  it('uses a neutral frame until a legacy preference can be rendered by the server', () => {
    const result = runBootstrap({ stored: 'pt' })
    expect(result.setAttribute).toHaveBeenCalledExactlyOnceWith('data-ui-language-bootstrap', '')
    expect(result.cookie).toBe('academy_ui_lang=pt')
    expect(result.reload).toHaveBeenCalledTimes(1)
  })

  it('does not loop when the cookie is blocked or already visible to the browser', () => {
    for (const options of [{ cookiesBlocked: true }, { existing: 'marketing=1; academy_ui_lang=pt' }]) {
      const result = runBootstrap({ stored: 'pt', ...options })
      expect(result.setAttribute).toHaveBeenCalledTimes(1)
      expect(result.reload).not.toHaveBeenCalled()
    }
  })

  it('does not hide English or treat an invalid saved locale as a preference', () => {
    for (const options of [{ stored: 'fr' }, { stored: 'en' }, { stored: 'pt', existing: 'academy_ui_lang=en' }]) {
      const result = runBootstrap(options)
      expect(result.setAttribute).not.toHaveBeenCalled()
      expect(result.reload).not.toHaveBeenCalled()
    }
  })

  it.each(['/blog', '/blog/a-post', '/industries/painting', '/privacy-policy', '/terms-of-service'])(
    'leaves the cached English page at %s visible',
    (pathname) => {
      const result = runBootstrap({ stored: 'pt', pathname })
      expect(result.getItem).not.toHaveBeenCalled()
      expect(result.setAttribute).not.toHaveBeenCalled()
      expect(result.reload).not.toHaveBeenCalled()
    },
  )
})
