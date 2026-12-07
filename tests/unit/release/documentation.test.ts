import { describe, expect, it, vi } from 'vitest'
import { verifyDocumentationRelease } from '@/scripts/release/documentation.mjs'

const expectedSha = 'a'.repeat(40)
const olderSha = 'b'.repeat(40)
const site = new URL('https://docs.xtimator.com')

describe('documentation release gate', () => {
  it('waits for the exact release marker on the public origin', async () => {
    const http = vi.fn()
      .mockResolvedValueOnce(Response.json({ commit: olderSha }))
      .mockResolvedValueOnce(Response.json({ commit: expectedSha }))
    const pause = vi.fn().mockResolvedValue(undefined)

    await verifyDocumentationRelease(site, expectedSha, { http, pause })

    expect(http.mock.calls[0][0].href).toBe(`${site.origin}/release.json?commit=${expectedSha}`)
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('fails when a successful response keeps serving the previous release', async () => {
    const http = vi.fn(async () => Response.json({ commit: olderSha }))
    const pause = vi.fn().mockResolvedValue(undefined)

    await expect(verifyDocumentationRelease(site, expectedSha, { http, pause })).rejects.toThrow(expectedSha)
    expect(http).toHaveBeenCalledTimes(10)
  })
})
