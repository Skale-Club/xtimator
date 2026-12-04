import { T } from '@/components/i18n/t'

export const documentationUrl = process.env.NEXT_PUBLIC_DOCUMENTATION_URL?.trim()

export function DocumentationLink({ className }: { className: string }) {
  if (!documentationUrl) return null

  return (
    <a href={documentationUrl} className={className}>
      <T>Documentation</T>
    </a>
  )
}
