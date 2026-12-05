'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useState, useTransition, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { MoreHorizontal } from 'lucide-react'
import { toast } from 'sonner'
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
import {
  archiveProjectAction,
  unarchiveProjectAction,
  deleteProjectAction,
  duplicateProjectAction,
} from '@/lib/actions/project'
import type { ProjectListStatus } from '@/lib/queries/project'
import { useTranslation } from '@/lib/i18n/use-translation'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import type { ProjectClientMenuAction } from '@/components/projects/project-table'
import { ProjectCoverDialog } from '@/components/projects/project-cover-dialog'
import { useManualEstimateAccess } from '@/components/billing/billing-state-context'
import { usePaywallReadOnly } from '@/components/billing/paywall-read-only'

interface Props {
  projectId: string
  projectName: string
  status: ProjectListStatus
  /** Phone card only: link or change the client from the menu. */
  clientAction?: ProjectClientMenuAction
}

export function ProjectRowActions({ projectId, projectName, status, clientAction }: Props) {
  const router = useRouter()
  const { t } = useTranslation()
  const [isPending, startTransition] = useTransition()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const readOnly = !useManualEstimateAccess()
  const coverReadOnly = usePaywallReadOnly()

  function run(
    action: () => Promise<{ data?: unknown; error?: string }>,
    successMsg: ReactNode
  ) {
    startTransition(async () => {
      const result = await action()
      if (result.error) toast.error(localizedNotice(t, pickUiError(result.error, [
        'This project has an estimate with a client signature and cannot be deleted.',
      ], 'Could not update the project. Please try again.')))
      else {
        toast.success(successMsg)
        router.refresh()
      }
    })
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            // 40px tap target on touch screens, the compact 32px from md up.
            className="h-10 w-10 md:h-8 md:w-8"
            aria-label={t('Actions')}
            onClick={(e) => e.stopPropagation()}
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          {clientAction && !readOnly && (
            <>
              <DropdownMenuItem onSelect={clientAction.onSelect}>{clientAction.label}</DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {!coverReadOnly && (
            <DropdownMenuItem onSelect={() => setCoverOpen(true)}>{t('Change thumbnail')}</DropdownMenuItem>
          )}
          {!readOnly && status === 'active' && (
            <>
              <DropdownMenuItem
                disabled={isPending}
                onSelect={() => run(() => duplicateProjectAction(projectId), localizedNotice(t, 'Project duplicated'))}
              >
                {t('Duplicate')}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isPending}
                onClick={() =>
                  run(() => archiveProjectAction(projectId), localizedNotice(t, '"{name}" archived', { name: projectName }))
                }
              >
                {t('Archive')}
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={isPending}
                onClick={() => setConfirmOpen(true)}
              >
                {t('Delete')}
              </DropdownMenuItem>
            </>
          )}
          {!readOnly && status === 'archived' && (
            <>
              <DropdownMenuItem
                disabled={isPending}
                onClick={() =>
                  run(
                    () => unarchiveProjectAction(projectId),
                    localizedNotice(t, '"{name}" unarchived', { name: projectName })
                  )
                }
              >
                {t('Unarchive')}
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={isPending}
                onClick={() => setConfirmOpen(true)}
              >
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

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Permanently delete project?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {`"${projectName}" ${t('will be permanently deleted along with all its recordings, photos, estimates, and activity. This action cannot be undone.')}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                run(
                  () => deleteProjectAction(projectId),
                  localizedNotice(t, '"{name}" permanently deleted', { name: projectName })
                )
                setConfirmOpen(false)
              }}
            >
              {isPending ? t('Deleting...') : t('Delete permanently')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
