'use client'
import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { EntryForm } from './entry-form'
import { createCompanyEntry } from '@/lib/actions/company-knowledge'
import type { CompanyKnowledgeEntryInput } from '@/lib/schemas/knowledge'
import { useTranslation } from '@/lib/i18n/use-translation'

export function EntryFormWrapper() {
  const [isPending, startTransition] = useTransition()
  const router = useRouter()
  const { t } = useTranslation()

  async function handleSave(data: CompanyKnowledgeEntryInput) {
    startTransition(async () => {
      const result = await createCompanyEntry({ ...data, source: data.source?.trim() || null })
      if (result.ok) {
        toast.success(localizedNotice(t, 'Entry created.'))
        router.push('/settings/knowledge')
      } else {
        toast.error(localizedNotice(t, pickUiError(result.message, [
          'This is a read-only demo. Create a free account to make changes.',
          'Validation failed',
          'Could not generate embedding — entry not saved. Try again.',
          'Failed to save entry. Please try again.',
        ], 'Something went wrong. Please try again.')))
      }
    })
  }

  return <EntryForm onSave={handleSave} isPending={isPending} />
}
