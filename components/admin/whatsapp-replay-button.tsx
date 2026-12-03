'use client'

import { useTransition } from 'react'
import { toast } from 'sonner'
import { useTranslation } from '@/lib/i18n/use-translation'
import { Button } from '@/components/ui/button'
import { T } from '@/components/i18n/t'
import { replayFailedWhatsAppIngress } from '@/lib/actions/admin-whatsapp-replay'
import { localizedNotice } from '@/lib/i18n/localized-notice'

export function WhatsAppReplayButton({ kind, id, failedAt }: { kind: string; id: string; failedAt: string }) {
  const { t } = useTranslation()
  const [pending, startTransition] = useTransition()
  function replay() {
    startTransition(async () => {
      try {
        const result = await replayFailedWhatsAppIngress(kind, id, failedAt)
        if (result === 'queued') {
          toast.success(localizedNotice(t, 'WhatsApp inbound replay queued.'))
          return
        }
        if (result === 'busy') toast.error(localizedNotice(t, 'This phone already has an active batch.'))
        else if (result === 'blocked') toast.error(localizedNotice(t, 'The current WhatsApp rollout blocks this replay.'))
        else if (result === 'dedup_expired') toast.error(localizedNotice(t, 'The safe replay window for this batch has expired.'))
        else toast.error(localizedNotice(t, 'Could not queue this WhatsApp replay.'))
      } catch {
        toast.error(localizedNotice(t, 'Could not queue this WhatsApp replay.'))
      }
    })
  }
  return <Button type="button" size="sm" variant="outline" disabled={pending} onClick={replay}><T>Replay inbound</T></Button>
}
