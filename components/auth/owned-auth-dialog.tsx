'use client'


import { T } from '@/components/i18n/t'
import Link from 'next/link'
import { AppIcon } from '@/components/ui/app-icon'
import { Dialog, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { BottomSheetCloseButton, BottomSheetContent } from '@/components/ui/bottom-sheet'
import '@/lib/visual-viewport'
import { PhoneSignIn } from './phone-sign-in'
import { useTranslation } from '@/lib/i18n/use-translation'

/** The thin brand gradient across the top edge of the sign-in card, with a soft glow under it. */
export function GradientTopLine() {
  return <>
    <div aria-hidden className="pointer-events-none absolute inset-x-8 top-0 z-20 h-px bg-[linear-gradient(90deg,transparent,hsl(var(--primary))_38%,hsl(var(--secondary))_68%,transparent)]" />
    <div aria-hidden className="pointer-events-none absolute left-1/2 top-0 h-24 w-48 -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
  </>
}

export function AuthBrand({ appName, logoUrl }: { appName: string; logoUrl: string | null }) {
  return <div className="flex items-center justify-center gap-3">
    <AppIcon appName={appName} logoUrl={logoUrl} className="size-11" />
    <span className="text-[1.75rem] font-bold leading-none tracking-tight">{appName}</span>
  </div>
}

export function AuthAgreement() {
  return <p className="mt-5 text-center text-xs leading-relaxed text-muted-foreground">
    <span className="block"><T text={"By continuing, you agree to our"} /></span>
    <span className="mt-0.5 inline-flex whitespace-nowrap">
      <Link href="/terms-of-service" className="text-foreground/80 underline-offset-2 hover:underline"><T text={"Terms of Service"} /></Link>
      <span className="whitespace-pre"> <T text={"and"} /> </span>
      <Link href="/privacy-policy" className="text-foreground/80 underline-offset-2 hover:underline"><T text={"Privacy Policy"} /></Link>.
    </span>
  </p>
}

export function OwnedAuthDialog({ branding, open, onClose, next }: {
  branding: { appName: string; logoUrl: string | null }; open: boolean; onClose: () => void; next?: string | null
}) {
  const { t } = useTranslation()
  return <Dialog open={open} onOpenChange={value => { if (!value) onClose() }}>
    <BottomSheetContent
      desktopClassName="sm:max-w-md"
      className="shadow-[0_24px_80px_rgba(0,0,0,0.65)]"
      // Only the close button, Escape or a deliberate drag on the handle closes it (the drag
      // goes through onOpenChange like the X). A stray tap beside the card (or on the
      // country list, the reCAPTCHA check or the keyboard closing) used to throw away the
      // number and the code being typed.
      onInteractOutside={event => event.preventDefault()}
    >
      <GradientTopLine />
      <div data-sheet-drag="" className="relative shrink-0 px-5 pb-4 pt-1 text-center touch-none sm:px-7 sm:pt-6">
        <div className="absolute right-3 top-0 z-30 sm:top-3"><BottomSheetCloseButton label={t('Close')} /></div>
        <AuthBrand appName={branding.appName} logoUrl={branding.logoUrl} />
        <DialogTitle className="sr-only">{t('Sign in to {appName}', { appName: branding.appName })}</DialogTitle>
        <DialogDescription className="mx-auto mt-4 max-w-sm text-center text-sm leading-6 text-muted-foreground">
          <T text={"Sign in or create your account with your phone or Google."} />
        </DialogDescription>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-6 sm:px-7 sm:pb-7">
        {open ? <PhoneSignIn next={next} /> : null}
        <AuthAgreement />
      </div>
    </BottomSheetContent>
  </Dialog>
}
