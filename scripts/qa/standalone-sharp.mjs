import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

const probe = `
import { realpathSync } from 'node:fs'
import { basename, isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const modules = realpathSync.native('node_modules')
function inArtifact(file) {
  const path = relative(modules, realpathSync.native(file))
  return path && !isAbsolute(path) && path.split(sep)[0] !== '..'
}

if (!inArtifact(fileURLToPath(import.meta.resolve('sharp')))) {
  throw new Error('Sharp resolved outside the standalone artifact')
}

const { default: sharp } = await import('sharp')
const { info } = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } })
  .resize(1, 1).webp().toBuffer({ resolveWithObject: true })
const native = process.report.getReport().sharedObjects.some(file => {
  const name = basename(file)
  return name.startsWith('sharp-') && name.endsWith('.node') && inArtifact(file)
})
if (!native || info.format !== 'webp' || info.width !== 1 || info.height !== 1) {
  throw new Error('Standalone native Sharp resize failed')
}
`

export async function assertStandaloneSharp(directory, { env, signal } = {}) {
  try {
    await exec(process.execPath, ['--report-exclude-env', '--input-type=module', '--eval', probe], {
      cwd: directory, env, signal, timeout: 10_000, windowsHide: true,
    })
  } catch {
    signal?.throwIfAborted()
    throw new Error('QA standalone artifact could not resize a WebP with native Sharp. Check the traced @img runtime libraries.')
  }
}
