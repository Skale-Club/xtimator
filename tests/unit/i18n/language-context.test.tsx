import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LanguageProvider,
  RequestLocaleContent,
  ScopedLanguageProvider,
  useAppLanguage,
  useLanguage,
  type Language,
} from '@/lib/i18n/language-context'

const labels: Record<Language, string> = { en: 'Save', pt: 'Salvar', es: 'Guardar' }

function LanguageDisplay() {
  const { language, setLanguage } = useLanguage()
  return (
    <div>
      <span data-testid="lang">{language}</span>
      <span data-testid="label">{labels[language]}</span>
      <button onClick={() => setLanguage('pt')}>Set PT</button>
      <button onClick={() => setLanguage('es')}>Set ES</button>
      <button onClick={() => setLanguage('en')}>Set EN</button>
    </div>
  )
}

function writeCookie(language: string, maxAge = 60) {
  document.cookie = `academy_ui_lang=${language}; Path=/; Max-Age=${maxAge}`
}

function cookie() {
  return document.cookie.match(/(?:^|;\s*)academy_ui_lang=([^;]*)/)?.[1]
}

beforeEach(() => {
  writeCookie('', 0)
  localStorage.clear()
  document.documentElement.lang = 'en'
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('initial app language', () => {
  it.each(['en', 'pt', 'es'] as const)('renders %s on the server and hydrates without a storage read', (language) => {
    localStorage.setItem('language', language === 'pt' ? 'es' : 'pt')
    const read = vi.spyOn(Storage.prototype, 'getItem')
    const app = <LanguageProvider initialLanguage={language}><LanguageDisplay /></LanguageProvider>
    const container = document.createElement('div')
    container.innerHTML = renderToString(app)
    document.body.append(container)
    const onRecoverableError = vi.fn()

    expect(container.querySelector('[data-testid="label"]')?.textContent).toBe(labels[language])
    expect(read).not.toHaveBeenCalled()
    render(app, { container, hydrate: true, onRecoverableError })

    expect(screen.getByTestId('label').textContent).toBe(labels[language])
    expect(document.documentElement.lang).toBe(language)
    expect(read).not.toHaveBeenCalled()
    expect(onRecoverableError).not.toHaveBeenCalled()
  })

  it('recovers an old localStorage-only preference and persists it for future requests', () => {
    localStorage.setItem('language', 'pt')
    render(<LanguageProvider initialLanguage={null}><LanguageDisplay /></LanguageProvider>)
    expect(screen.getByTestId('lang').textContent).toBe('pt')
    expect(cookie()).toBe('pt')
  })

  it('defaults to English if storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage disabled', 'SecurityError')
    })
    render(<LanguageProvider initialLanguage={null}><LanguageDisplay /></LanguageProvider>)
    expect(screen.getByTestId('lang').textContent).toBe('en')
  })
})

describe('changing language', () => {
  it('updates the app and both preference stores immediately, coalescing the server refresh', async () => {
    const refresh = vi.fn()
    render(
      <LanguageProvider initialLanguage="en" onPreferencePersisted={refresh}>
        <LanguageDisplay />
      </LanguageProvider>,
    )
    fireEvent.click(screen.getByText('Set PT'))
    expect(screen.getByTestId('lang').textContent).toBe('pt')
    expect(cookie()).toBe('pt')
    fireEvent.click(screen.getByText('Set ES'))
    expect(screen.getByTestId('lang').textContent).toBe('es')
    expect(cookie()).toBe('es')
    expect(localStorage.getItem('language')).toBe('es')
    expect(document.documentElement.lang).toBe('es')

    await act(async () => {})
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('keeps language, input state, focus and setter identity across stale server refreshes', () => {
    const setters: Array<(lang: Language) => void> = []
    function Input() {
      setters.push(useLanguage().setLanguage)
      return <input aria-label="Draft" />
    }
    const view = (initialLanguage: Language) => (
      <LanguageProvider initialLanguage={initialLanguage}>
        <LanguageDisplay />
        <Input />
      </LanguageProvider>
    )
    const { rerender } = render(view('en'))
    const input = screen.getByRole('textbox')
    input.focus()
    fireEvent.change(input, { target: { value: 'Unfinished draft' } })
    fireEvent.click(screen.getByText('Set ES'))
    rerender(view('pt'))

    expect(screen.getByTestId('lang').textContent).toBe('es')
    expect(screen.getByRole('textbox')).toBe(input)
    expect(document.activeElement).toBe(input)
    expect((input as HTMLInputElement).value).toBe('Unfinished draft')
    expect(new Set(setters).size).toBe(1)
  })

  it('defers old locale-dependent server data while keeping unrelated content mounted', () => {
    const view = (language: Language, course: string) => (
      <LanguageProvider initialLanguage="en">
        <LanguageDisplay />
        <input aria-label="Draft" />
        <RequestLocaleContent language={language}><p>{course}</p></RequestLocaleContent>
      </LanguageProvider>
    )
    const { rerender } = render(view('en', 'English course'))
    const input = screen.getByRole('textbox')
    expect(screen.getByText('English course')).toBeTruthy()
    fireEvent.click(screen.getByText('Set PT'))
    expect(screen.queryByText('English course')).toBeNull()
    rerender(view('pt', 'Curso em português'))
    expect(screen.getByText('Curso em português')).toBeTruthy()
    expect(screen.getByRole('textbox')).toBe(input)
  })

  it('keeps available server data when the browser cannot persist a locale', () => {
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {})
    render(
      <LanguageProvider initialLanguage={null}>
        <LanguageDisplay />
        <RequestLocaleContent language="en"><p>Available course</p></RequestLocaleContent>
      </LanguageProvider>,
    )
    fireEvent.click(screen.getByText('Set PT'))
    expect(screen.getByTestId('lang').textContent).toBe('pt')
    expect(screen.getByText('Available course')).toBeTruthy()
  })

  it('keeps the in-memory locale when cookies and localStorage are unavailable', async () => {
    const refresh = vi.fn()
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {})
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage disabled', 'SecurityError')
    })
    render(
      <LanguageProvider initialLanguage="en" onPreferencePersisted={refresh}>
        <LanguageDisplay />
      </LanguageProvider>,
    )
    fireEvent.click(screen.getByText('Set PT'))
    await act(async () => {})
    expect(screen.getByTestId('lang').textContent).toBe('pt')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('keeps an explicit selection on focus while a blocked write leaves the older cookie readable', async () => {
    writeCookie('pt')
    const blocked = vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {})
    const refresh = vi.fn()
    render(
      <LanguageProvider initialLanguage="pt" onPreferencePersisted={refresh}>
        <LanguageDisplay />
      </LanguageProvider>,
    )
    fireEvent.click(screen.getByText('Set ES'))
    act(() => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('pageshow'))
    })
    expect(cookie()).toBe('pt')
    expect(screen.getByTestId('lang').textContent).toBe('es')
    expect(refresh).not.toHaveBeenCalled()

    blocked.mockRestore()
    writeCookie('en')
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'language', newValue: 'en' })))
    await act(async () => {})
    expect(screen.getByTestId('lang').textContent).toBe('en')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('reads the current canonical preference on a cross-tab storage event', async () => {
    const refresh = vi.fn()
    render(
      <LanguageProvider initialLanguage="en" onPreferencePersisted={refresh}>
        <LanguageDisplay />
      </LanguageProvider>,
    )
    writeCookie('es')
    localStorage.setItem('language', 'es')
    // A delayed event from an earlier Portuguese selection cannot roll back Spanish.
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'language', newValue: 'pt' })))
    expect(screen.getByTestId('lang').textContent).toBe('es')
    expect(document.documentElement.lang).toBe('es')
    await act(async () => {})
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('keeps English public pages readable without overriding the app choice', () => {
    writeCookie('pt')
    const view = (staticEnglish: boolean) => (
      <LanguageProvider initialLanguage={null} staticEnglish={staticEnglish}>
        <LanguageDisplay />
      </LanguageProvider>
    )
    const { rerender } = render(view(true))
    expect(screen.getByTestId('lang').textContent).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    rerender(view(false))
    expect(screen.getByTestId('lang').textContent).toBe('pt')
    expect(document.documentElement.lang).toBe('pt')
  })
})

describe('scoped document language', () => {
  it('allows a fixed server-supplied language without serializing a callback', () => {
    render(<ScopedLanguageProvider language="es"><LanguageDisplay /></ScopedLanguageProvider>)
    fireEvent.click(screen.getByText('Set PT'))
    expect(screen.getByTestId('lang').textContent).toBe('es')
  })

  it('preserves the app locale for operator-only content inside a document scope', () => {
    function AppLanguage() {
      return <span>{useAppLanguage()}</span>
    }
    render(
      <LanguageProvider initialLanguage="pt">
        <ScopedLanguageProvider language="es">
          <LanguageDisplay />
          <AppLanguage />
        </ScopedLanguageProvider>
      </LanguageProvider>,
    )
    expect(screen.getByTestId('lang').textContent).toBe('es')
    expect(screen.getByText('pt')).toBeTruthy()
    expect(document.documentElement.lang).toBe('pt')
  })
})
