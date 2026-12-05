// Some browsers omit HEIC's MIME type, so also recognize the file name and brand.
const HEIC_FTYP_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']
export const JOB_PHOTO_UPLOAD_EDGE = 4_000

export function isImageUpload(file: File): boolean {
  return file.type.startsWith('image/') || (!file.type && /\.(heic|heif|jpe?g|png|webp)$/i.test(file.name))
}

export async function isLikelyHeic(file: File): Promise<boolean> {
  if (/\.(heic|heif)$/i.test(file.name)) return true
  if (file.type === 'image/heic' || file.type === 'image/heif') return true

  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  if (header.length < 12) return false
  const boxType = String.fromCharCode(...header.slice(4, 8))
  if (boxType !== 'ftyp') return false
  const brand = String.fromCharCode(...header.slice(8, 12)).toLowerCase()
  return HEIC_FTYP_BRANDS.includes(brand)
}

export async function compressImage(
  file: File,
  maxEdge: number = 2000,
  quality: number = 0.85
): Promise<Blob> {
  if (file.size > 32 * 1024 * 1024) throw new Error('Photo is too large to process')
  const image = new Image()
  const src = URL.createObjectURL(file)
  let bitmap: ImageBitmap | undefined
  try {
    const loaded = new Promise<boolean>((resolve) => {
      image.onload = () => resolve(true)
      image.onerror = () => resolve(false)
    })
    image.src = src
    if (!await loaded) {
      if (!await isLikelyHeic(file)) throw new Error('Failed to load image')
      const { heicTo } = await import('heic-to/csp')
      bitmap = await heicTo({ blob: file, type: 'bitmap' })
    }
    const sourceWidth = bitmap?.width ?? image.naturalWidth
    const sourceHeight = bitmap?.height ?? image.naturalHeight
    if (!sourceWidth || !sourceHeight || sourceWidth * sourceHeight > 50_000_000) {
      throw new Error('Photo exceeds the processing dimensions')
    }
    const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(sourceWidth * scale))
    canvas.height = Math.max(1, Math.round(sourceHeight * scale))
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('Photo conversion is unavailable')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap ?? image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Compression failed')), 'image/jpeg', quality)
    })
  } finally {
    bitmap?.close()
    URL.revokeObjectURL(src)
  }
}
