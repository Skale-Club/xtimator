'use client'

import { PublicLinkError, type PublicLinkErrorProps } from '@/components/share/public-link-error'

export default function CanonicalEstimateError(props: PublicLinkErrorProps) {
  return <PublicLinkError {...props} kind="estimate" />
}
