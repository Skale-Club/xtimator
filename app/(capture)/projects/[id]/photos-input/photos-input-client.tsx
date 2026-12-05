'use client'
import { PhotosInput } from '@/components/projects/photos-input'
import type { ProjectDetail } from '@/lib/queries/project'

interface PhotosInputClientProps {
  project: ProjectDetail
  companyId: string
  photosAllowed: boolean
  trialPhotoLimit?: number
}

export function PhotosInputClient({ project, companyId, photosAllowed, trialPhotoLimit }: PhotosInputClientProps) {
  return <PhotosInput project={project} companyId={companyId} projectId={project.id}
    photosAllowed={photosAllowed} trialPhotoLimit={trialPhotoLimit} />
}
