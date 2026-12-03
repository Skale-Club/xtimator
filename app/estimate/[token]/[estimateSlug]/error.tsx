'use client'

import { PublicLinkError, type PublicLinkErrorProps } from '@/components/share/public-link-error'

export default function FriendlyEstimateError(props: PublicLinkErrorProps) {
  return <PublicLinkError {...props} kind="estimate" />
}
