import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { normalizeJobPhoto } from '@/lib/image/webp'

describe('stored job photos', () => {
  it('stores a 5000 × 4000 original as a WebP inside the configured dimensions and byte limit', async () => {
    const source = await sharp({ create: { width: 5000, height: 4000, channels: 3, background: '#abc' } }).jpeg().toBuffer()
    const result = await normalizeJobPhoto(source)
    expect(await sharp(result).metadata()).toMatchObject({ format: 'webp', width: 2000, height: 1600 })
    expect(result.length).toBeLessThanOrEqual(500_000)
  })

  it('respects EXIF rotation and keeps small images at their original resolution', async () => {
    const source = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#abc' } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer()
    expect(await sharp(await normalizeJobPhoto(source)).metadata()).toMatchObject({ width: 400, height: 600 })
  })

  it('rejects unsupported images and enforces the final encoded byte ceiling', async () => {
    await expect(normalizeJobPhoto(Buffer.from('bad file'))).rejects.toThrow()
    const source = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#abc' } }).jpeg().toBuffer()
    await expect(normalizeJobPhoto(source, 2000, 1)).rejects.toThrow(/size limit/)
  })
})
