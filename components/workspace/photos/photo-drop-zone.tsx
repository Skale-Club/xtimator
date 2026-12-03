'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useRef, useState, useCallback } from 'react'
import { Upload, CameraIcon, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { compressImage, isLikelyHeic } from '@/lib/utils/image-compressor'
import { uploadProjectPhoto } from '@/lib/actions/photo'
import type { Photo } from '@/lib/queries/photo'
import { useTranslation } from '@/lib/i18n/use-translation'

interface PhotoDropZoneProps {
  projectId: string
  companyId: string
  currentCount: number
  maxPhotos?: number
  onPhotosUploaded: (photos: Photo[]) => void
}

export function PhotoDropZone({
  projectId,
  companyId,
  currentCount,
  maxPhotos = 20,
  onPhotosUploaded,
}: PhotoDropZoneProps) {
  const { t } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState({ completed: 0, total: 0 })

  const processFiles = useCallback(
    async (files: FileList | File[]) => {
      const fileArray = Array.from(files).filter((f) => f.type.startsWith('image/'))
      if (fileArray.length === 0) {
        toast.error(localizedNotice(t, 'No image files selected'))
        return
      }

      // Enforce 20-photo limit
      if (currentCount + fileArray.length > maxPhotos) {
        const remaining = maxPhotos - currentCount
        toast.error(
          localizedNotice(t, 'Maximum {limit} photos per project. You can add {remaining} more.', { limit: maxPhotos, remaining })
        )
        return
      }

      setIsUploading(true)
      setUploadProgress({ completed: 0, total: fileArray.length })

      const newPhotos: Photo[] = []

      for (let i = 0; i < fileArray.length; i++) {
        const file = fileArray[i]

        // Pre-launch audit fix: HEIC/HEIF (iPhone default camera format) can't
        // be decoded by <canvas> in most browsers — reject with a clear
        // message rather than silently uploading raw HEIC bytes mislabeled
        // as image/jpeg (which broke thumbnails and AI photo analysis).
        if (await isLikelyHeic(file)) {
          toast.error(
            localizedNotice(t,
              'Photo {number} is in HEIC format, which isn\'t supported. On iPhone, go to Settings > Camera > Formats and choose "Most Compatible".',
              { number: i + 1 })
          )
          continue
        }

        // Compress image; on failure, skip rather than upload a mislabeled blob.
        let blob: Blob
        try {
          blob = await compressImage(file, 2000, 0.85)
        } catch {
          toast.error(localizedNotice(t, 'Failed to process photo {number}', { number: i + 1 }))
          continue
        }

        // Upload the already-compressed blob — server re-encodes to WebP and
        // creates the DB record in one round-trip.
        const fd = new FormData()
        fd.set('file', blob, `${crypto.randomUUID()}.jpg`)
        const result = await uploadProjectPhoto(projectId, fd, currentCount + i)
        if ('error' in result) {
          console.error('Project photo upload failed', result.error)
          toast.error(localizedNotice(t, 'Failed to upload photo {number}', { number: i + 1 }))
          continue
        }

        newPhotos.push(result.data as Photo)
        setUploadProgress({ completed: i + 1, total: fileArray.length })
      }

      setIsUploading(false)
      if (newPhotos.length > 0) {
        onPhotosUploaded(newPhotos)
        toast.success(newPhotos.length === 1
          ? localizedNotice(t, '{count} photo uploaded', { count: newPhotos.length })
          : localizedNotice(t, '{count} photos uploaded', { count: newPhotos.length }))
      }
    },
    [projectId, currentCount, maxPhotos, onPhotosUploaded, t]
  )

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }, [])

  const handleDragLeave = useCallback(() => {
    setIsDragging(false)
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setIsDragging(false)
      if (e.dataTransfer.files.length > 0) {
        processFiles(e.dataTransfer.files)
      }
    },
    [processFiles]
  )

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files.length > 0) {
        processFiles(e.target.files)
        e.target.value = ''
      }
    },
    [processFiles]
  )

  const remaining = maxPhotos - currentCount

  return (
    <div className="space-y-3">
      {/* Hidden file inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleFileChange}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Drop zone — Phase 71-08: glass border + gradient-accent empty state */}
      <div
        className={`border-2 border-dashed rounded-lg p-4 sm:p-8 text-center transition-colors ${
          isDragging
            ? 'border-[hsl(var(--primary))] bg-[var(--glass-bg-light)]'
            : 'border-[var(--glass-border)] hover:border-[hsl(var(--primary))]/60'
        }`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {isUploading ? (
          <div className="flex flex-col items-center gap-2">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">
              {t('Uploading {done}/{total}…', { done: uploadProgress.completed, total: uploadProgress.total })}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            {/* Gradient-brand accent circle (UI-SPEC empty-state pattern) */}
            <div className="flex h-12 w-12 items-center justify-center rounded-full gradient-brand shadow-glow-brand">
              <Upload className="h-6 w-6 text-white" />
            </div>
            <p className="text-sm text-muted-foreground">
              {t('Drop photos here or click to upload')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('{count} / {limit} photos', { count: currentCount, limit: maxPhotos })}
              {remaining > 0 && remaining < maxPhotos && ` (${t('{count} remaining', { count: remaining })})`}
            </p>
            {/* flex-wrap: two buttons do not fit side by side inside a phone dialog */}
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={remaining <= 0}
              >
                <Upload className="h-4 w-4 mr-1.5" />
                {t('Upload Photos')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => cameraInputRef.current?.click()}
                disabled={remaining <= 0}
              >
                <CameraIcon className="h-4 w-4 mr-1.5" />
                {t('Take Photo')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
