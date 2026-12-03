import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LoginForm } from '@/app/(auth)/login/login-form'
import { PausedEstimateSheet } from '@/components/billing/paused-estimate-sheet'
import { LanguageProvider, ScopedLanguageProvider, useLanguage, type Language } from '@/lib/i18n/language-context'

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  getAttemptOutcome: vi.fn(),
  router: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() },
  query: new URLSearchParams('paused=attempt'),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => '/projects/project',
  useSearchParams: () => mocks.query,
  useRouter: () => mocks.router,
}))
vi.mock('@/lib/auth/mode', () => ({ ownedAuthEnabled: () => false }))
vi.mock('@/lib/actions/auth', () => ({ signIn: mocks.signIn, resetPassword: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: vi.fn() }))
vi.mock('@/components/auth/phone-sign-in', () => ({ PhoneSignIn: () => null }))
vi.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: ({ onToken }: { onToken: (token: string) => void }) => (
    <button type="button" onClick={() => onToken('test-token')}>Complete test CAPTCHA</button>
  ),
}))
vi.mock('@/lib/actions/attempt-outcome', () => ({ getAttemptOutcome: mocks.getAttemptOutcome }))
vi.mock('@/lib/estimate/poll-outcome', () => ({ getCurrentEstimateId: vi.fn(), pollEstimateOutcome: vi.fn() }))
vi.mock('@/components/capture/capture-paused', () => ({ CapturePaused: () => null, pausedSubtitle: () => '' }))
vi.mock('@/components/capture/capture-processing-overlay', () => ({ CaptureProcessingOverlay: () => null }))

function renderInPortuguese(content: ReactNode) {
  vi.spyOn(document, 'cookie', 'get').mockReturnValue('')
  vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {})
  let setLocale: (language: Language) => void = () => {}
  function CaptureLocaleSetter() {
    const { setLanguage } = useLanguage()
    useEffect(() => { setLocale = setLanguage }, [setLanguage])
    return null
  }
  render(
    <LanguageProvider initialLanguage="pt">
      <CaptureLocaleSetter />
      {content}
    </LanguageProvider>,
  )
  return (language: Language) => act(() => setLocale(language))
}

afterEach(() => {
  cleanup()
  localStorage.removeItem('language')
  vi.resetAllMocks()
  vi.restoreAllMocks()
})

describe('error messages look up the current locale', () => {
  it('retranslates existing login field errors without resubmitting or losing input', async () => {
    const changeLanguage = renderInPortuguese(<LoginForm appName="Xtimator" logoUrl={null} />)
    const email = screen.getByRole<HTMLInputElement>('textbox')
    fireEvent.change(email, { target: { value: 'invalid' } })
    fireEvent.submit(email.form!)
    expect(await screen.findByText('Informe um endereço de e-mail válido.')).toBeTruthy()

    changeLanguage('es')
    expect(screen.getByText('Ingresa un correo electrónico válido.')).toBeTruthy()
    changeLanguage('en')
    expect(screen.getByText('Please enter a valid email address.')).toBeTruthy()
    expect(email.value).toBe('invalid')

    changeLanguage('pt')
    fireEvent.change(email, { target: { value: 'contact@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Complete test CAPTCHA' }))
    fireEvent.submit(email.form!)
    const password = await screen.findByLabelText<HTMLInputElement>('Senha')
    fireEvent.submit(password.form!)
    expect(await screen.findByText('A senha é obrigatória.')).toBeTruthy()

    changeLanguage('es')
    expect(screen.getByText('La contraseña es obligatoria.')).toBeTruthy()
    changeLanguage('en')
    expect(screen.getByText('Password is required.')).toBeTruthy()
    expect(mocks.signIn).not.toHaveBeenCalled()
  })

  it('updates a paused-estimate status in the app locale without reopening or requerying the sheet', async () => {
    mocks.getAttemptOutcome.mockResolvedValue({ state: 'unauthorized' })
    const changeLanguage = renderInPortuguese(
      <ScopedLanguageProvider language="en"><PausedEstimateSheet /></ScopedLanguageProvider>,
    )
    expect(await screen.findByText('Este orçamento não está mais pausado.')).toBeTruthy()

    changeLanguage('es')
    expect(screen.getByText('Este presupuesto ya no está en pausa.')).toBeTruthy()
    changeLanguage('en')
    expect(screen.getByText('This estimate is no longer paused.')).toBeTruthy()
    expect(mocks.getAttemptOutcome).toHaveBeenCalledTimes(1)
  })
})
