import 'server-only'

import { cache } from 'react'
import { getChangeOrderByShareToken } from '@/lib/change-orders/queries'

// The layout, metadata and page share the authorized read for this request.
export const loadPublicChangeOrder = cache(getChangeOrderByShareToken)
