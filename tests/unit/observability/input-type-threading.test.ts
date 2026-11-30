import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * EVENT-03 (static source read): the photo and manual-text entrypoints pass
 * their input type to the shared controller. The controller creates dispatch
 * identities and forwards the same IDs to the outcome poller.
 */

function read(rel: string): string {
  return readFileSync(resolve(process.cwd(), rel), 'utf8')
}

const PHOTOS_INPUT = 'components/projects/photos-input.tsx'
const TEXT_DESCRIBE = 'components/projects/text-describe.tsx'
const DEDICATED_GENERATION = 'components/projects/dedicated-generation-outcome.ts'
const CAPTURE_RECORDER = 'components/capture/capture-recorder.tsx'
const EVENTS = 'lib/inngest/events.ts'

describe('EVENT-03: attemptId + inputType threading', () => {
  it.each([
    [PHOTOS_INPUT, 'photo'],
    [TEXT_DESCRIBE, 'manual_text'],
  ])('%s passes its %s input type to the generation controller', (file, inputType) => {
    expect(read(file)).toMatch(new RegExp(`useDedicatedGeneration\\(\\{[^}]*inputType: '${inputType}'`))
  })

  it('creates UUIDs for new identities and forwards the submitted lineage to dispatch and polling', () => {
    const src = read(DEDICATED_GENERATION)
    expect(src).toMatch(/attemptId:[^,\n]*crypto\.randomUUID\(\)/)
    expect(src).toMatch(/requestId:\s*crypto\.randomUUID\(\)/)
    expect(src).toMatch(/body:\s*JSON\.stringify\(\{\s*projectId,\s*attemptId:\s*submitted\.attemptId,\s*requestId:\s*submitted\.requestId,\s*inputType\s*\}\)/)
    expect(src).toMatch(/const\s*\{\s*attemptId,\s*requestId\s*\}\s*=\s*submitted/)
    expect(src).toMatch(/pollEstimateOutcome\(\{\s*projectId,\s*attemptId,\s*requestId,/)
  })

  it('capture-recorder tags its dispatch with inputType:recording', () => {
    const src = read(CAPTURE_RECORDER)
    expect(src).toContain("'recording'")
    expect(src).toMatch(/inputType/)
  })

  it('AnalyzePhotosPayload declares attemptId and inputType', () => {
    const src = read(EVENTS)
    const match = src.match(/AnalyzePhotosPayload\s*=\s*\{[\s\S]*?\}/)
    expect(match, 'AnalyzePhotosPayload type not found').not.toBeNull()
    const block = match![0]
    expect(block).toMatch(/attemptId/)
    expect(block).toMatch(/inputType/)
  })
})
