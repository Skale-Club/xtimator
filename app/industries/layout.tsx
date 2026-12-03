import type { ReactNode } from 'react'
import { MarketingTags } from '@/components/marketing/marketing-tags'

// These English landing pages use one static version for every visitor.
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
