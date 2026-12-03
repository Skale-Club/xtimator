'use client'

import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { openNewProjectModal } from '@/lib/utils/modal-url'
import { useTranslation } from '@/lib/i18n/use-translation'

/** The Projects screen's permanent creation entry, including filtered views. */
export function NewProjectButton() {
  const { t } = useTranslation()
  return (
    <Button variant="primary" size="sm" className="h-9 shrink-0" onClick={openNewProjectModal} data-tour="new-project" data-testid="projects-create">
      <Plus className="size-4" aria-hidden />
      {t('New Project')}
    </Button>
  )
}
