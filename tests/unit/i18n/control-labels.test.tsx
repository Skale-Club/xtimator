import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CopyButton } from '@/app/(app)/settings/integrations/mcp/copy-button'
import { CompanySearchInput } from '@/app/admin/inbox/settings/company-search-input'
import { T } from '@/components/i18n/t'
import { TranslatedTitle } from '@/components/i18n/translated-title'
import { SettingsCard } from '@/components/settings/settings-ui'
import { LanguageProvider, useLanguage, type Language } from '@/lib/i18n/language-context'

afterEach(() => {
  cleanup()
  localStorage.removeItem('language')
  vi.restoreAllMocks()
})

describe('locale-aware control labels', () => {
  it('changes visible copy and native attributes without refreshing or replacing a focused draft', () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('')
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {})
    const refresh = vi.fn()
    let changeLanguage: (language: Language) => void = () => {}

    function Controls() {
      const { setLanguage } = useLanguage()
      useEffect(() => { changeLanguage = setLanguage }, [setLanguage])

      return (
        <SettingsCard title={<T>Theme</T>} description={<T>Applies to this device only.</T>}>
          <CopyButton value="https://example.com" label="Copy URL" />
          <CompanySearchInput defaultValue="" />
          <TranslatedTitle source="Paid {date}" values={{ date: '2026-12-01' }}><T>Paid</T></TranslatedTitle>
        </SettingsCard>
      )
    }

    render(<LanguageProvider initialLanguage="en" onPreferencePersisted={refresh}><Controls /></LanguageProvider>)
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Company name' })
    expect(screen.getByRole('button', { name: 'Copy URL' }).textContent).toBe('Copy URL')
    input.focus()
    fireEvent.change(input, { target: { value: 'Acme draft' } })

    act(() => changeLanguage('pt'))

    expect(screen.getByRole('heading', { name: 'Tema' })).toBeTruthy()
    expect(screen.getByText('Vale apenas para este dispositivo.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copiar URL' }).textContent).toBe('Copiar URL')
    expect(screen.getByPlaceholderText('Encontre uma empresa pelo nome')).toBe(input)
    expect(input.getAttribute('aria-label')).toBe('Nome da empresa')
    expect(screen.getByText('Pago').getAttribute('title')).toBe('Pago em 2026-12-01')
    expect(input.value).toBe('Acme draft')
    expect(document.activeElement).toBe(input)
    expect(refresh).not.toHaveBeenCalled()
  })
})
