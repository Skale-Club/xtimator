import type { ReactNode } from 'react'
import { MarketingTags } from '@/components/marketing/marketing-tags'

// English editorial pages share their ISR output across app language preferences.
export const dynamic = 'force-static'

/** Public marketing section: loads the marketing tags and the cookie banner. */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <MarketingTags />
    </>
  )
}
