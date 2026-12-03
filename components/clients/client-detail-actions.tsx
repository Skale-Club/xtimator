'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { MoreHorizontal, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
import { deleteClientAction } from '@/lib/actions/client'
import type { ClientDetail } from '@/lib/queries/clients'
import { useTranslation } from '@/lib/i18n/use-translation'

interface ClientDetailActionsProps {
  client: ClientDetail
}

export function ClientDetailActions({ client }: ClientDetailActionsProps) {
  const router = useRouter()
  const { t } = useTranslation()
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [isPending, startTransition] = useTransition()

  function handleConfirmDelete() {
    startTransition(async () => {
      const result = await deleteClientAction(client.id)
      if (result.error) {
        toast.error(localizedNotice(t, result.error))
        setDeleteDialogOpen(false)
        return
      }
      toast.success(localizedNotice(t, '"{name}" deleted', { name: client.name }))
      router.push('/clients')
    })
  }

  return (
    <>
      {/* Delete behind ⋯: the header's visible buttons are for
          reaching the client (call, message, email) and starting a project. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon" className="size-9 shrink-0 rounded-lg" aria-label={`${t('Client actions')}: ${client.name}`}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleteDialogOpen(true)}>
            <Trash2 className="h-4 w-4" />
            {t('Delete client')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Delete Client')}</AlertDialogTitle>
            <AlertDialogDescription>
              {client.project_count > 0
                ? `"${client.name}" has ${client.project_count} project(s). Deleting will remove the client association from those projects. ${t('This action cannot be undone')}.`
                : `${t('Are you sure?')} ${t('This action cannot be undone')}.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              disabled={isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isPending ? t('Deleting...') : t('Delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
