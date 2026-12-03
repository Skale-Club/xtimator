
import { T } from '@/components/i18n/t'
import { ShieldCheck } from 'lucide-react'
import { endSupportSessionAction } from '@/lib/auth/support-mode-actions'

interface SupportModeBannerProps {
  companyName: string
  adminEmail: string
}

/**
 * Persistent banner shown across the tenant app shell while a super admin is
 * viewing a company via the "View as Company" support session (SUPPORT-02;
 * renamed per 157-CONTEXT.md NAMING-02, internal names/files unchanged).
 * Mirrors DemoBanner's exact structure/classes — see
 * components/demo/demo-banner.tsx.
 */
export function SupportModeBanner({ companyName, adminEmail }: SupportModeBannerProps) {
  return (
    <div className="flex items-center justify-center gap-2 border-b border-primary/20 bg-primary/10 px-4 py-2 text-sm text-foreground">
      <ShieldCheck className="h-4 w-4 shrink-0 text-primary" />
      <span className="text-center">
        <T text={"Viewing"} /> <strong>{companyName}</strong> <T text={"as"} /> {adminEmail}.{' '}
        <form action={endSupportSessionAction} className="inline">
          <button
            type="submit"
            className="font-semibold underline underline-offset-2 hover:no-underline"
          >
            <T text={"Exit view"} />
          </button>
        </form>
      </span>
    </div>
  )
}
