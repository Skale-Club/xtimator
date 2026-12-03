'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import { useRef, useState } from 'react'
import { Camera } from 'lucide-react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'

const MAX_FILE_SIZE = 2 * 1024 * 1024 // 2MB
const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg']
const MIN_WIDTH = 600
const MIN_HEIGHT = 315

/**
 * Heuristic: a URL is "managed" (uploaded via this admin flow) when it points
 * at the platform-brand bucket's `og-images/` directory. We also accept the
 * legacy `branding-assets/og-images/` path so a future bucket rename or
 * historic upload doesn't accidentally trip the migration banner.
 */
function isManagedOgUrl(url: string): boolean {
  return url.includes('/platform-brand/og-images/') || url.includes('/branding-assets/og-images/')
}

interface OgImageUploaderProps {
  currentUrl: string | null
  onFileSelect: (file: File, preview: string) => void
  onRemove: () => void
}

export function OgImageUploader({
  currentUrl,
  onFileSelect,
  onRemove,
}: OgImageUploaderProps) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const [localPreview, setLocalPreview] = useState<string | null>(null)
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null)

  const preview = localPreview ?? currentUrl
  const showExternalHint =
    !localPreview && currentUrl != null && currentUrl !== '' && !isManagedOgUrl(currentUrl)

  function handleClick() {
    inputRef.current?.click()
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    // Reset input so the same file can be re-selected
    e.target.value = ''

    if (!ACCEPTED_TYPES.includes(file.type)) {
      toast.error(localizedNotice(t, 'Unsupported image format. Please upload a PNG or JPG file.'))
      return
    }

    if (file.size > MAX_FILE_SIZE) {
      toast.error(localizedNotice(t, 'OG image must be under 2MB. Please choose a smaller file.'))
      return
    }

    const objectUrl = URL.createObjectURL(file)
    setLocalPreview(objectUrl)
    setDimensions(null) // reset so onLoad re-measures
    onFileSelect(file, objectUrl)
  }

  function handleRemove() {
    setLocalPreview(null)
    setDimensions(null)
    onRemove()
  }

  function handleImgLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const img = e.currentTarget
    setDimensions({ w: img.naturalWidth, h: img.naturalHeight })
  }

  const tooSmall =
    dimensions != null && (dimensions.w < MIN_WIDTH || dimensions.h < MIN_HEIGHT)

  return (
    <div className="flex flex-col items-start gap-2">
      {showExternalHint && (
        <p className="text-xs text-muted-foreground italic">
          <T text={"Currently using external URL. Upload a managed image to better track usage."} />
        </p>
      )}

      <button
        type="button"
        aria-label={t('Upload OG image')}
        onClick={handleClick}
        className="cursor-pointer rounded-lg border border-dashed border-border hover:border-muted-foreground transition-colors aspect-[1200/630] w-full max-w-md overflow-hidden bg-muted/30"
      >
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={preview}
            alt={t('OG image preview')}
            onLoad={handleImgLoad}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-muted-foreground">
            <Camera className="h-8 w-8" />
            <span className="text-sm"><T text={"Upload OG image"} /></span>
            <span className="text-xs opacity-70"><T text={"1200 x 630 recommended"} /></span>
          </div>
        )}
      </button>

      <input
        ref={inputRef}
        type="file"
        accept=".png,.jpg,.jpeg"
        className="hidden"
        onChange={handleFileChange}
      />

      {dimensions && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">
            {dimensions.w} <T text={"x"} /> {dimensions.h}
          </span>
          {tooSmall && (
            <span className="text-xs text-destructive">
              <T text={"Recommended at least 600 x 315 (detected"} /> {dimensions.w} <T text={"x"} /> {dimensions.h})
            </span>
          )}
        </div>
      )}

      <span className="text-xs text-muted-foreground">
        <T text={"Ideal: 1200 x 630 (Facebook/Twitter card spec)"} />
      </span>

      {preview ? (
        <div className="flex gap-3">
          <button
            type="button"
            onClick={handleClick}
            className="text-sm text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <T text={"Change"} />
          </button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button
                type="button"
                className="text-sm text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <T text={"Remove"} />
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle><T text={"Remove OG image?"} /></AlertDialogTitle>
                <AlertDialogDescription>
                  <T text={"This will remove the OG image from search and social previews. Continue?"} />
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel><T text={"Cancel"} /></AlertDialogCancel>
                <AlertDialogAction onClick={handleRemove}><T text={"Remove"} /></AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      ) : null}
    </div>
  )
}
