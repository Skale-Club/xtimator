import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const config = fileURLToPath(new URL('./vitest.config.mts', import.meta.url))
const run = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', '--config', config, '--maxWorkers=1', '--reporter=json',
], { cwd: root, encoding: 'utf8' })

if (run.error) throw run.error

let report
try {
  report = JSON.parse(run.stdout)
} catch {
  process.stderr.write(run.stdout + run.stderr)
  throw new Error('Vitest did not produce a JSON report')
}

const probes = report.testResults.flatMap((file) => file.assertionResults.map((test) => ({
  title: test.title,
  status: test.status,
  ...(test.failureMessages.length ? { failures: test.failureMessages } : {}),
})))

console.log(JSON.stringify({
  interpretation: 'Passing defect probes confirm the reported behavior on the checked out code.',
  passed: report.numPassedTests,
  failed: report.numFailedTests,
  exitCode: run.status,
  probes,
}, null, 2))

if (run.status !== 0) process.stderr.write(run.stderr)
process.exitCode = run.status ?? 1
