import Link from 'next/link'
import { T } from '@/components/i18n/t'

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="text-sm text-muted-foreground">404</p>
      <h1 className="text-2xl font-semibold"><T>Page not found</T></h1>
      <p className="max-w-sm text-muted-foreground"><T>The page you requested could not be found.</T></p>
      <Link href="/" className="rounded-md bg-primary px-4 py-2 text-primary-foreground"><T>Back to home</T></Link>
    </main>
  )
}
