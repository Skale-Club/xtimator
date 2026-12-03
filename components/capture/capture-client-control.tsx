'use client'

import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { ClientPicker } from '@/components/clients/client-picker'
import { ClientSheet } from '@/components/clients/client-sheet'
import { linkProjectToClient } from '@/lib/actions/project'
import { useTranslation } from '@/lib/i18n/use-translation'

/** Reuses the project's client relationship in every capture layout. */
export function CaptureClientControl({ projectId, companyId, currentClientId, onClientChange }: {
  projectId: string
  companyId: string
  currentClientId: string | null
  onClientChange: (clientId: string | null) => void
}) {
  const { t } = useTranslation()
  const [creating, setCreating] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <>
      <ClientPicker
        variant="capture"
        triggerRef={triggerRef}
        modal
        projectId={projectId}
        currentClientId={currentClientId}
        side="top"
        onLinked={onClientChange}
        onUnlinked={() => onClientChange(null)}
        onCreateNew={() => setCreating(true)}
      />
      <ClientSheet
        open={creating}
        onOpenChange={setCreating}
        client={null}
        companyId={companyId}
        returnFocus={triggerRef}
        onCreated={async (createdId) => {
          const result = await linkProjectToClient(projectId, createdId)
          if (result.error) throw new Error(result.error)
          onClientChange(createdId)
          toast.success(t('Client linked'))
        }}
      />
    </>
  )
}
