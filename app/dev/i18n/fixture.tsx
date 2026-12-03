'use client'

import Link from 'next/link'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { LanguageToggle } from '@/components/app-shell/language-toggle'
import { T } from '@/components/i18n/t'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ScopedLanguageProvider } from '@/lib/i18n/language-context'
import { useTranslation } from '@/lib/i18n/use-translation'

export function I18nFixture({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const shellRef = useRef<HTMLElement>(null)

  useEffect(() => {
    shellRef.current?.setAttribute('data-hydrated', 'true')
  }, [])

  return (
    <main ref={shellRef} data-testid="i18n-fixture" className="mx-auto flex w-full max-w-md flex-col gap-4 p-6">
      <LanguageToggle />
      <label htmlFor="fixture-draft" data-i18n-probe="field"><T>Company Name</T></label>
      <Input id="fixture-draft" data-testid="fixture-draft" />
      <nav className="flex gap-4">
        <Link href="/dev/i18n" prefetch={true} data-testid="fixture-home" data-i18n-probe="home">
          <T>Dashboard</T>
        </Link>
        <Link href="/dev/i18n/second" prefetch={true} data-testid="fixture-next" data-i18n-probe="next">
          <T>Settings</T>
        </Link>
      </nav>
      {children}
      <Dialog>
        <DialogTrigger asChild>
          <Button type="button" data-testid="fixture-dialog"><T>Edit</T></Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle data-i18n-probe="dialog"><T>Edit</T></DialogTitle>
          <DialogDescription><T>Company Name</T></DialogDescription>
        </DialogContent>
      </Dialog>
      <Button type="button" data-testid="fixture-toast" onClick={() => {
        toast.success(<span data-i18n-probe="toast">{t('Saved')}</span>)
      }}>
        <T>Save</T>
      </Button>
      <ScopedLanguageProvider language="en">
        <p lang="en" data-testid="fixture-document"><T>Estimate</T></p>
      </ScopedLanguageProvider>
    </main>
  )
}
