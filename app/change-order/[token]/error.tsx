'use client'

import { PublicLinkError, type PublicLinkErrorProps } from '@/components/share/public-link-error'

export default function ChangeOrderError(props: PublicLinkErrorProps) {
  return <PublicLinkError {...props} kind="change-order" />
}
