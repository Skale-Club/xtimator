import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { useState, type ReactNode } from 'react'
import { LanguageProvider, useLanguage } from '@/lib/i18n/language-context'
import { useTranslation } from '@/lib/i18n/use-translation'
import { localizedNotice } from '@/lib/i18n/localized-notice'
import { createTranslator, type UiTranslate } from '@/lib/i18n/translator'
import { uiErrorMessage, validationMessage } from '@/lib/i18n/validation-message'
import { LocalizedError } from '@/components/i18n/localized-error'

beforeEach(() => {
  localStorage.clear()
  document.cookie = 'academy_ui_lang=; Max-Age=0; Path=/'
})

describe('messages survive language changes', () => {
  it('re-renders active notices and an old async callback in the current app language', () => {
    let finishOldOperation!: () => void
    function Fixture() {
      const { t } = useTranslation()
      const { setLanguage } = useLanguage()
      const [notice, setNotice] = useState<ReactNode>(null)
      return <>
        <button onClick={() => {
          setNotice(localizedNotice(t, 'Save'))
          finishOldOperation = () => setNotice(localizedNotice(t, 'Cancel'))
        }}>start</button>
        <button onClick={() => setLanguage('pt')}>portuguese</button>
        <button onClick={() => setLanguage('es')}>spanish</button>
        <div data-testid="notice">{notice}</div>
      </>
    }
    render(<LanguageProvider initialLanguage="en"><Fixture /></LanguageProvider>)
    fireEvent.click(screen.getByText('start'))
    expect(screen.getByTestId('notice').textContent).toBe('Save')
    fireEvent.click(screen.getByText('portuguese'))
    expect(screen.getByTestId('notice').textContent).toBe('Salvar')
    act(() => finishOldOperation())
    expect(screen.getByTestId('notice').textContent).toBe('Cancelar')
    fireEvent.click(screen.getByText('spanish'))
    expect(screen.getByTestId('notice').textContent).toBe('Cancelar')
  })

  it('keeps recipient document notices in their document language', () => {
    const { t } = createTranslator('pt', 'document')
    const html = renderToString(<LanguageProvider initialLanguage="es">{localizedNotice(t, 'Save')}</LanguageProvider>)
    expect(html).toBe('Salvar')
  })

  it('retains the simple translator-adapter contract', () => {
    const t: UiTranslate = vi.fn(source => 'translated:' + source)
    expect(localizedNotice(t, 'Save')).toBe('translated:Save')
  })

  it('relocalizes exact legacy field errors and safe server-error panels', () => {
    expect(validationMessage('Informe o nome do cliente', 'required', 'en')).toBe('Client name is required')
    expect(validationMessage('Informe o nome do cliente', 'required', 'es')).not.toBe('Informe o nome do cliente')
    expect(uiErrorMessage('Informe o nome do cliente', 'en')).toBe('Client name is required')
    const html = renderToString(<LanguageProvider initialLanguage="pt"><LocalizedError message="Private provider diagnostic" /></LanguageProvider>)
    expect(html).not.toContain('Private provider diagnostic')
    expect(html).toContain('Algo deu errado')
  })
})
