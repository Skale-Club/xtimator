'use client'
import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { togglePostStatus, deletePost } from './actions'
import { useTranslation } from '@/lib/i18n/use-translation'

type BlogPostActionsProps = {
  id: string
  status: 'draft' | 'published'
}

export function BlogPostActions({ id, status }: BlogPostActionsProps) {
  const [isPending, startTransition] = useTransition()
  const router = useRouter()
  const { t } = useTranslation()

  function handleToggle() {
    startTransition(async () => {
      const result = await togglePostStatus(id, status)
      if (result.ok) {
        toast.success(status === 'draft' ? localizedNotice(t, 'Post published.') : localizedNotice(t, 'Post moved to draft.'))
        router.refresh()
      } else {
        toast.error(localizedNotice(t, pickUiError(result.message, [], 'Something went wrong. Please try again.')))
      }
    })
  }

  function handleDelete() {
    if (!confirm(t('Delete this post? This cannot be undone.'))) return
    startTransition(async () => {
      const result = await deletePost(id)
      if (result.ok) {
        toast.success(localizedNotice(t, 'Post deleted.'))
        router.refresh()
      } else {
        toast.error(localizedNotice(t, pickUiError(result.message, [], 'Something went wrong. Please try again.')))
      }
    })
  }

  return (
    <div className="flex items-center justify-end gap-2">
      <button
        onClick={handleToggle}
        disabled={isPending}
        className="text-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
      >
        {status === 'draft' ? t('Publish') : t('Unpublish')}
      </button>
      <button
        onClick={handleDelete}
        disabled={isPending}
        className="text-xs text-destructive hover:text-destructive/80 transition-colors disabled:opacity-50"
      >
        {t('Delete')}
      </button>
    </div>
  )
}
