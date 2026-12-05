'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import Link from 'next/link'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { deleteProjectAction } from '@/lib/actions/project'
import { toast } from 'sonner'
import { useTranslation } from '@/lib/i18n/use-translation'
import type { ProjectClientMenuAction } from '@/components/projects/project-table'
import { ProjectCoverDialog } from '@/components/projects/project-cover-dialog'
import { useManualEstimateAccess } from '@/components/billing/billing-state-context'
import { usePaywallReadOnly } from '@/components/billing/paywall-read-only'

interface ProjectActionsProps {
  projectId: string
  projectName: string
  /** Phone card only: link or change the client from the menu. */
  clientAction?: ProjectClientMenuAction
}

export function ProjectActions({ projectId, projectName, clientAction }: ProjectActionsProps) {
  const { t } = useTranslation()
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const readOnly = !useManualEstimateAccess()
  const coverReadOnly = usePaywallReadOnly()
  const [isDeleting, startDeleteTransition] = useTransition()
  function handleDelete() {
    startDeleteTransition(async () => {
      const result = await deleteProjectAction(projectId)
      if (result.error) {
        toast.error(localizedNotice(t, pickUiError(result.error, [
          'This project has an estimate with a client signature and cannot be deleted.',
          'Your free credits are used up. Subscribe to Xtimator Pro to keep working.',
          'This is a read-only demo. Create a free account to make changes.',
        ], 'Failed to delete project. Please try again.')))
      } else {
        toast.success(localizedNotice(t, 'Project deleted'))
        setShowDeleteDialog(false)
      }
    })
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-8 w-8">
            <MoreHorizontal className="h-4 w-4" />
            <span className="sr-only"><T text={"Actions"} /></span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {clientAction && !readOnly && (
            <>
              <DropdownMenuItem onSelect={clientAction.onSelect}>{clientAction.label}</DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem asChild>
            <Link href={`/projects/${projectId}`}>{t('View')}</Link>
          </DropdownMenuItem>
          {!readOnly && (
            <DropdownMenuItem asChild>
              <Link href={`/projects/${projectId}`}>{t('Edit')}</Link>
            </DropdownMenuItem>
          )}
          {!coverReadOnly && (
            <DropdownMenuItem onSelect={() => setCoverOpen(true)}>{t('Change thumbnail')}</DropdownMenuItem>
          )}
          {!readOnly && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setShowDeleteDialog(true)}>
                {t('Delete')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {!coverReadOnly && (
        <ProjectCoverDialog
          open={coverOpen}
          onOpenChange={setCoverOpen}
          projectId={projectId}
          projectName={projectName}
        />
      )}

      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Delete Project')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('Are you sure?')} {t('This action cannot be undone')}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting ? t('Deleting...') : t('Delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
