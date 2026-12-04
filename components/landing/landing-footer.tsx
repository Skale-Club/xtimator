'use client'


import { T } from '@/components/i18n/t'
import Link from 'next/link'
import { AppIcon } from '@/components/ui/app-icon'
import { GooglePlayBadge } from '@/components/landing/google-play-badge'
import { CookieSettingsLink } from '@/components/marketing/cookie-settings-link'
import { DocumentationLink, documentationUrl } from '@/components/marketing/documentation-link'

interface LandingFooterProps {
  appName: string
  logoUrl: string | null
  onOpenAuth?: (mode: 'login' | 'signup') => void
  /** Server decision for the Google Play badge (false inside the TWA and on iOS). */
  showStoreBadge?: boolean
}

export function LandingFooter({ appName, logoUrl, onOpenAuth, showStoreBadge = true }: LandingFooterProps) {

  return (
    // pb env(safe-area-inset-bottom): keeps the footer clear of the iOS home
    // indicator when the landing page runs as an installed PWA.
    <footer className="border-t border-white/5 bg-background pt-5 pb-[env(safe-area-inset-bottom,_0px)] sm:pt-16 sm:pb-[calc(4rem_+_env(safe-area-inset-bottom,_0px))]">
      <div className="mx-auto max-w-6xl px-6 sm:px-8 lg:px-10">
        <div className="grid gap-8 sm:grid-cols-4 sm:gap-12 lg:gap-8">
          <div className="sm:col-span-2">
            <Link href="/" className="inline-flex items-center gap-2.5 transition-opacity hover:opacity-80">
              <AppIcon logoUrl={logoUrl} appName={appName} className="h-6 w-6" />
              <span className="text-[17px] font-bold tracking-tight sm:text-lg">{appName}</span>
            </Link>
            <p className="mt-2 sm:mt-6 max-w-xs text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
              <T text={"AI-powered estimates for service businesses that quote on site. Built for speed, designed for pros."} />
            </p>
            {showStoreBadge && (
              <GooglePlayBadge placement="footer" className="-ml-[9px] mt-3 h-[52px] sm:mt-5" />
            )}
          </div>

          <div className="grid grid-cols-2 gap-6 sm:contents">
            <div>
              <h2 className="text-sm font-semibold text-white"><T text={"Product"} /></h2>
              <ul className="mt-4 sm:mt-6 space-y-1 text-sm text-muted-foreground">
                <li>
                  <Link href="/#features" className="inline-block py-1.5 transition-colors hover:text-white"><T text={"Features"} /></Link>
                </li>
                <li>
                  <Link href="/#how-it-works" className="inline-block py-1.5 transition-colors hover:text-white"><T text={"How it works"} /></Link>
                </li>
                <li>
                  <Link href="/industries" className="inline-block py-1.5 transition-colors hover:text-white"><T text={"Industries"} /></Link>
                </li>
                <li>
                  <Link href="/blog" className="inline-block py-1.5 transition-colors hover:text-white"><T text={"Blog"} /></Link>
                </li>
                {documentationUrl && (
                  <li>
                    <DocumentationLink className="inline-block py-1.5 transition-colors hover:text-white" />
                  </li>
                )}
                <li>
                  <button type="button" onClick={() => onOpenAuth?.('signup')} className="inline-block py-1.5 transition-colors hover:text-white"><T text={"Start"} /></button>
                </li>
              </ul>
            </div>

            <div>
              <h2 className="text-sm font-semibold text-white"><T text={"Legal"} /></h2>
              <ul className="mt-4 sm:mt-6 space-y-1 text-sm text-muted-foreground">
                <li>
                  <Link href="/privacy-policy" className="inline-block py-1.5 transition-colors hover:text-white"><T text={"Privacy Policy"} /></Link>
                </li>
                <li>
                  <Link href="/terms-of-service" className="inline-block py-1.5 transition-colors hover:text-white"><T text={"Terms of Service"} /></Link>
                </li>
                <li>
                  <CookieSettingsLink className="inline-block py-1.5 transition-colors hover:text-white" />
                </li>
                <li>
                  <a href="/demo/entry" data-xt-cta="demo" data-xt-cta-placement="footer" className="inline-block py-1.5 transition-colors hover:text-white"><T text={"See Demo"} /></a>
                </li>
              </ul>
            </div>
          </div>
        </div>
        
        <div className="mt-3 flex flex-col items-start justify-between gap-3 border-t border-white/5 pt-3 sm:mt-16 sm:gap-6 sm:pt-8 sm:flex-row sm:items-center">
          <div className="flex flex-col gap-1">
            <p className="text-[13px] text-muted-foreground sm:text-sm">
              &copy; {new Date().getFullYear()} {appName}. All rights reserved.
            </p>
            <p className="text-xs text-muted-foreground"><T text={"Developed by Skale Club"} /></p>
          </div>
          <Link href="/blog" className="hidden text-sm text-muted-foreground transition-colors hover:text-white sm:block">
            <T text={"Estimating guides"} />
          </Link>
        </div>
      </div>
    </footer>
  )
}
