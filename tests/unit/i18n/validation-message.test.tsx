import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { useForm } from 'react-hook-form'
import { Form, FormField, FormItem, FormMessage } from '@/components/ui/form'
import { LanguageProvider } from '@/lib/i18n/language-context'
import { validationMessage } from '@/lib/i18n/validation-message'
import { validationMessageKeys } from '@/lib/i18n/validation-translations'
import { hasTranslation } from '@/lib/i18n/translator'
import { emergencyCopy, emergencyLanguage } from '@/lib/i18n/emergency-copy'

describe('validation messages', () => {
  it.each(['pt', 'es'] as const)('ships every known validation message in %s', language => {
    for (const source of validationMessageKeys) expect(hasTranslation(source, language), source).toBe(true)
  })

  it('renders field errors in Portuguese in server HTML, before effects or network', () => {
    function Fixture() {
      const form = useForm({ defaultValues: { name: '' }, errors: { name: { type: 'required', message: 'Client name is required' } } })
      return <Form {...form}><FormField control={form.control} name="name" render={() => <FormItem><FormMessage /></FormItem>} /></Form>
    }
    const html = renderToString(<LanguageProvider initialLanguage="pt"><Fixture /></LanguageProvider>)
    expect(html).toContain('Informe o nome do cliente')
    expect(html).not.toContain('Client name is required')
  })

  it('preserves an already localized schema-factory message', () => {
    expect(validationMessage('Informe o nome do cliente', 'custom', 'pt')).toBe('Informe o nome do cliente')
  })

  it('maps default Zod issues and unknown errors to safe local messages', () => {
    expect(validationMessage('Invalid email address', 'invalid_format', 'es')).toBe('Ingresa un correo electrónico válido.')
    expect(validationMessage('Private provider diagnostic', 'server', 'pt')).toBe('Confira este campo.')
    expect(validationMessage('Too big: expected number <=100', 'too_big', 'pt')).toBe('Este valor é muito longo ou muito grande.')
  })

  it('resolves the independent emergency screen without main catalogs or providers', () => {
    expect(emergencyLanguage('academy_ui_lang=es; other=value', 'pt')).toBe('es')
    expect(emergencyLanguage('', 'pt')).toBe('pt')
    expect(emergencyLanguage('academy_ui_lang=invalid', undefined)).toBe('en')
    expect(emergencyCopy.pt.retry).toBe('Tentar novamente')
    expect(emergencyCopy.es.retry).toBe('Intentar de nuevo')
  })
})
