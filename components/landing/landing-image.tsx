import Image, { type ImageProps } from 'next/image'
import { useState } from 'react'
import { parseStorageProxyPath } from '@/lib/storage/asset-url'

const MANAGED_IMAGE_FOLDERS = new Set(['hero-images', 'hero-bg-images', 'step-images', 'feature-images'])

function isManagedLandingWebp(src: string): boolean {
  // Next's image loader extracts the deployment marker before validating the path.
  // Other query parameters can carry credentials for legacy asset URLs.
  const queryStart = src.indexOf('?')
  if (src.includes('#')) return false
  if (queryStart !== -1 && !/^dpl=[a-zA-Z0-9._~-]+$/.test(src.slice(queryStart + 1))) return false

  const path = queryStart === -1 ? src : src.slice(0, queryStart)
  const asset = parseStorageProxyPath(path)
  if (asset?.bucket !== 'platform-brand' || asset.segments.length !== 2) return false
  const [folder, filename] = asset.segments
  return MANAGED_IMAGE_FOLDERS.has(folder) && filename.endsWith('.webp')
}

export function LandingImage({ src, ...props }: Omit<ImageProps, 'src' | 'unoptimized' | 'onError'> & { src: string }) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  const optimized = failedSource !== src && isManagedLandingWebp(src)

  return (
    <Image
      {...props}
      src={src}
      unoptimized={!optimized}
      onError={optimized ? () => setFailedSource(src) : undefined}
    />
  )
}
