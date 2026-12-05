import 'server-only'
import sharp from 'sharp'

/**
 * Convert an uploaded image File to WebP server-side. Used by every image
 * upload path in the app so stored images are consistently WebP regardless
 * of what the user uploaded (PNG/JPG/WebP in, WebP out).
 *
 * Deliberately NOT used for favicons — an .ico/.svg converted to WebP breaks
 * `<link rel="icon">` semantics, so that upload path stays raw.
 */
export async function convertImageToWebp(file: File, quality = 85): Promise<Buffer> {
  const input = Buffer.from(await file.arrayBuffer())
  return sharp(input).webp({ quality }).toBuffer()
}

export const JOB_PHOTO_MAX_INPUT_BYTES = 18 * 1024 * 1024
export const JOB_PHOTO_DEFAULT_EDGE = 2_000
export const JOB_PHOTO_DEFAULT_BYTES = 500_000

/**
 * Normalize job photos before writing them to storage. The upload and decoded
 * pixel bounds limit processing, while the output bound controls stored bytes.
 */
export async function normalizeJobPhoto(
  input: Buffer,
  maxEdge = JOB_PHOTO_DEFAULT_EDGE,
  maxBytes = JOB_PHOTO_DEFAULT_BYTES,
): Promise<Buffer> {
  if (!input.length || input.length > JOB_PHOTO_MAX_INPUT_BYTES) throw new Error('Invalid photo size')
  const photo = sharp(input, { limitInputPixels: 50_000_000, failOn: 'error' })
  const { format } = await photo.metadata()
  if (!format || !['jpeg', 'png', 'webp', 'heif'].includes(format)) throw new Error('Unsupported photo format')

  for (const [ratio, quality] of [[1, 85], [1, 72], [0.8, 72], [0.6, 65], [0.4, 60]]) {
    const edge = Math.floor(maxEdge * ratio)
    const buffer = await photo.clone()
      .autoOrient()
      .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality })
      .toBuffer()
    if (buffer.length <= maxBytes) return buffer
  }
  throw new Error('Photo exceeds the optimized size limit')
}
