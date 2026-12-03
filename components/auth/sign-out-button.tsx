'use client'


import { T } from '@/components/i18n/t'
import { Button } from '@/components/ui/button'
import { signOut } from '@/lib/auth/sign-out'
import { Loader2, LogOut } from 'lucide-react'
import { useTransition } from 'react'
import { useTranslation } from '@/lib/i18n/use-translation'

export function SignOutButton() {
  const { t } = useTranslation()
  const [isPending, startTransition] = useTransition()

  return (
    <Button
      variant="outline"
      onClick={() => startTransition(() => signOut(t))}
      disabled={isPending}
      className="min-h-[44px]"
      aria-label={t('Sign out')}
    >
      {isPending ? (
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <LogOut className="mr-2 h-4 w-4" />
      )}
      <T text={"Sign out"} />
    </Button>
  )
}
