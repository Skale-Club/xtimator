import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readRequestUiLanguage } from '@/lib/i18n/request-locale'

const { readCookie } = vi.hoisted(() => ({ readCookie: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: readCookie }) }))

beforeEach(() => {
  readCookie.mockReset()
})

describe('request locale', () => {
  it.each(['en', 'pt', 'es'])('uses the existing preference cookie for %s', async (value) => {
    readCookie.mockReturnValue({ name: 'academy_ui_lang', value })
    expect(await readRequestUiLanguage()).toBe(value)
    expect(readCookie).toHaveBeenCalledExactlyOnceWith('academy_ui_lang')
  })

  it.each([undefined, '', 'pt-BR', 'es; path=/'])('treats %s as an unresolved preference', async (value) => {
    readCookie.mockReturnValue(value === undefined ? undefined : { name: 'academy_ui_lang', value })
    expect(await readRequestUiLanguage()).toBeNull()
  })
})
