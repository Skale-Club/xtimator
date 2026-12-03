import { auditCatalog } from './catalog-coverage.mjs'

const args = process.argv.slice(2)
if (args.some(arg => !['--check', '--json'].includes(arg))) {
  console.error('Usage: node scripts/i18n/audit.mjs [--json] [--check]')
  process.exitCode = 2
} else {
  const { inventory, problems, catalog } = auditCatalog()
  const { uses, dynamic, raw, runtimeTranslate, notifications, staleNotices, errors } = inventory
  if (args.includes('--json')) {
    console.log(JSON.stringify({ uses, dynamic, raw, runtimeTranslate, notifications, staleNotices, errors, problems }, null, 2))
  } else {
    const count = new Set(uses.map(use => use.key)).size
    const summary = [
      count + ' translation keys',
      'PT ' + catalog.pt.size,
      'ES ' + catalog.es.size,
      dynamic.length + ' dynamic keys',
      raw.length + ' raw candidates',
      problems.length + ' coverage problems',
    ]
    console.log(summary.join(' | '))
    if (args.includes('--check')) {
      for (const issue of problems.slice(0, 30)) {
        console.error(issue.file + ':' + issue.line + ' ' + issue.problem + (issue.key ? ' ' + JSON.stringify(issue.key) : ''))
      }
      if (problems.length > 30) console.error('Use --json for the complete report.')
    }
  }
  if (args.includes('--check') && problems.length) process.exitCode = 1
}
