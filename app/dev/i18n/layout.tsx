import { notFound } from 'next/navigation'
import { PRIVATE_ROBOTS } from '@/lib/seo/route-policy'
import { I18nFixture } from './fixture'

export const metadata = { robots: PRIVATE_ROBOTS }

export default function Layout({ children }: { children: React.ReactNode }) {
  if (process.env.NODE_ENV !== 'development') notFound()
  return <I18nFixture>{children}</I18nFixture>
}
