/**
 * lib/storage/upload-limits.ts
 *
 * Browser upload size validation. R2 tickets bind the declared byte length
 * in the PUT signature. Supabase uploads also use the bucket's storage limits.
 */
export const MAX_UPLOAD_BYTES = {
  // 100 MiB covers multi-hour recordings in webm/opus.
  audio: 100 * 1024 * 1024,
} as const

export type SizeLimitedBucket = keyof typeof MAX_UPLOAD_BYTES

export function isPositiveUploadSize(size: unknown): size is number {
  return typeof size === 'number' && Number.isInteger(size) && size > 0
}

export function maxUploadBytes(bucket: string): number | null {
  return bucket in MAX_UPLOAD_BYTES ? MAX_UPLOAD_BYTES[bucket as SizeLimitedBucket] : null
}
