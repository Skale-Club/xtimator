import { renderHook } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'

let language: 'en' | 'pt' | 'es' = 'en'
let appLanguage: 'en' | 'pt' | 'es' = 'pt'
vi.mock('@/lib/i18n/language-context', () => ({
  useLanguage: () => ({ language }),
  useAppLanguage: () => appLanguage,
}))
import { useAppTranslation, useTranslation } from '@/lib/i18n/use-translation'
import { createTranslator, translateText } from '@/lib/i18n/translator'

function readTranslation() { return renderHook(() => useTranslation()).result.current }
function readAppTranslation() { return renderHook(() => useAppTranslation()).result.current }

afterEach(() => vi.unstubAllGlobals())

describe('synchronous UI translations', () => {
  it('keeps translator identity stable until the locale changes', () => {
    language = 'pt'
    const { result, rerender } = renderHook(() => useTranslation())
    const original = result.current.t
    rerender()
    expect(result.current.t).toBe(original)
    language = 'es'
    rerender()
    expect(result.current.t).not.toBe(original)
    expect(result.current.t('Save')).toBe('Guardar')
  })
  it.each([['en', 'Save'], ['pt', 'Salvar'], ['es', 'Guardar']] as const)(
    'returns the first %s value immediately, with all network access denied', (locale, expected) => {
      language = locale
      const fetch = vi.fn(() => { throw new Error('Network must not be used to render UI') })
      vi.stubGlobal('fetch', fetch)
      expect(readTranslation().t('Save')).toBe(expected)
      expect(fetch).not.toHaveBeenCalled()
    },
  )
  it('ignores stale browser/API translations and unavailable storage', () => {
    language = 'pt'
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('Storage blocked') },
      setItem: () => { throw new Error('Storage blocked') },
    })
    expect(readTranslation().t('Dashboard')).toBe('Painel')
  })
  it('never displays or enqueues unknown English or provider errors', () => {
    language = 'pt'
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(readTranslation().t('Unregistered private provider error')).toBe('Esta informação não está disponível.')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('keeps operator translation in the app language within another document scope', () => {
    language = 'en'
    appLanguage = 'pt'
    expect(readTranslation().t('Save')).toBe('Save')
    expect(readAppTranslation().t('Save')).toBe('Salvar')
  })
  it('interpolates values after translating and treats values as data', () => {
    expect(translateText('Signature of {name}', 'pt', { name: '<Customer>' })).toBe('Assinatura de <Customer>')
    expect(translateText('Signature of {name}', 'en', { name: 'João' })).toBe('Signature of João')
  })
  it('leaves punctuation, blank values and numbers unchanged', () => {
    expect(translateText('—', 'pt')).toBe('—')
    expect(translateText('', 'es')).toBe('')
    expect(translateText('1 / 20', 'pt')).toBe('1 / 20')
  })
  it('selects plural source messages before interpolation', () => {
    const translator = createTranslator('en')
    expect(translator.tn('{count} photo', '{count} photos', 1)).toBe('1 photo')
    expect(translator.tn('{count} photo', '{count} photos', 2)).toBe('2 photos')
  })
})
