// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { auditCatalog } from '../../../scripts/i18n/catalog-coverage.mjs'

function auditFixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'xtimator-i18n-'))
  try {
    for (const folder of ['app', 'components', 'hooks', 'lib']) mkdirSync(join(root, folder))
    for (const [file, source] of Object.entries(files)) {
      const path = join(root, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, source)
    }
    return auditCatalog(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('UI translation catalog coverage', () => {
  it('covers product translation calls without runtime requests or conflicting entries', () => {
    const { problems } = auditCatalog()
    const output = problems.slice(0, 25).map(problem =>
      problem.file + ':' + problem.line + ' ' + problem.problem + ' ' + (problem.key ?? ''),
    )
    expect(problems.length, output.join('\n')).toBe(0)
  })

  it('follows actual imports, renamed translators, finite values, and JSX entities', () => {
    const { inventory, problems } = auditFixture({
      'lib/i18n/use-translation.ts': 'export function useTranslation() { return { t: (s: string) => s } }',
      'lib/i18n/request-locale.ts': 'export async function getRequestTranslator() { return { t: (s: string) => s } }',
      'components/i18n/t.tsx': 'export function T() { return null }',
      'lib/i18n/translations.ts': "export const staticDict = { pt: { Settings: 'Configurações', 'Hello, {name}': 'Olá, {name}', 'Account & billing': 'Conta e cobrança' }, es: { Settings: 'Configuración', 'Hello, {name}': 'Hola, {name}', 'Account & billing': 'Cuenta y facturación' } }",
      'app/page.tsx': [
        "import { useTranslation as useStrings } from '@/lib/i18n/use-translation'",
        "import { getRequestTranslator as useRequestStrings } from '@/lib/i18n/request-locale'",
        "import { T as Text } from '@/components/i18n/t'",
        "const rows = [{ name: 'Settings' }, { name: 'Hello, {name}' }]",
        'function unrelated(t: (value: string) => string) { return t("Not a catalog use") }',
        'export function Page() {',
        '  const { t: message } = useStrings()',
        "  return <><Text>Account &amp; billing</Text>{rows.map(row => message(row.name, { name: 'Eva' }))}<p>Google</p></>",
        '}',
        "export async function ServerLabel() { const { t: local } = await useRequestStrings(); return <span>{local('Settings')}</span> }",
      ].join('\n'),
    })
    expect(problems).toEqual([])
    expect(inventory.uses.map(use => use.key).sort()).toEqual(['Account & billing', 'Hello, {name}', 'Settings', 'Settings'])
    expect(inventory.raw).toEqual([expect.objectContaining({ value: 'Google', classification: 'brand' })])
  })

  it('reports invalid placeholders, shadowed entries, unknown keys, and endpoint requests', () => {
    const { inventory, problems } = auditFixture({
      'lib/i18n/use-translation.ts': 'export function useTranslation() { return { t: (s: string) => s } }',
      'lib/i18n/localized-notice.tsx': 'export function localizedNotice(t: (source: string) => string, source: string) { return t(source) }',
      'lib/i18n/legacy.ts': "export const legacy = { pt: { Settings: 'Ajustes' } }",
      'lib/i18n/translations.ts': [
        "import { legacy } from './legacy'",
        "export const staticDict = { pt: { ...legacy.pt, Settings: 'Configurações', 'Hello, {name}': 'Olá, {person}' }, es: { Settings: '', Settings: 'Configuración' } }",
      ].join('\n'),
      'app/page.tsx': [
        "import { useTranslation } from '@/lib/i18n/use-translation'",
        "import { localizedNotice as noticeCopy } from '@/lib/i18n/localized-notice'",
        "import { toast as notice } from 'sonner'",
        'export function Page(props: { name: string; error: string }) {',
        '  const { t } = useTranslation()',
        "  fetch('/api/' + 'translate')",
        '  notice.error(props.error)',
        "  notice.success(t('Settings'), { description: 'Saved settings', id: 'save-result' })",
        "  notice.info(noticeCopy(t, 'Status changed'))",
        "  window.confirm('Delete company?')",
        `  return <><button aria-label="Show profile">{t('Hello, {name}', { person: props.name })}{t(props.name)}</button><p>{props.error}</p></>`,
        '}',
      ].join('\n'),
    })
    expect(problems.map(problem => problem.problem)).toEqual(expect.arrayContaining([
      expect.stringContaining('overrides a different value'),
      'es entry is empty',
      'es contains a duplicate key in the same object',
      'pt entry changes placeholders',
      'Missing catalog locales es',
      'Missing placeholder values name',
      'Unexpected placeholder values person',
      'Translation key cannot be enumerated',
      'Runtime UI translation endpoint',
      'Untranslated JSX copy',
      'Untranslated error expression',
      'Untranslated notification toast.error',
      'Untranslated notification toast.success.description',
      'Untranslated notification confirm',
      'Notification translation must stay reactive',
    ]))
    expect(problems.some(problem => problem.key === 'save-result')).toBe(false)
    expect(inventory.uses).toContainEqual(expect.objectContaining({ kind: 'notice', key: 'Status changed' }))
    expect(inventory.notifications.some(entry => entry.expression.includes('noticeCopy'))).toBe(false)
  })
})
