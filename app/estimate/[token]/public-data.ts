import 'server-only'

import { cache } from 'react'
import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { ESTIMATE_UNLOCK_COOKIE, hasValidUnlock } from '@/lib/auth/share-password'
import { isSupportedLanguage } from '@/lib/i18n/resolve-estimate-language'
import { createTranslator } from '@/lib/i18n/translator'
import {
  getEstimateByPublicToken,
  getEstimateByShareToken,
  getShareLockCheck,
  getShareLockCheckByPublicToken,
  type ShareEstimateData,
  type ShareLockCheck,
} from '@/lib/queries/share'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// Request-scoped: the layout, metadata and page share a single lock read.
export const loadCanonicalEstimateLock = cache(async (token: string): Promise<ShareLockCheck> => (
  UUID.test(token) ? getShareLockCheck(token) : { status: 'missing' }
))
export const loadFriendlyEstimateLock = cache(getShareLockCheckByPublicToken)

export const loadCanonicalEstimate = cache(getEstimateByShareToken)
export const loadFriendlyEstimate = cache(getEstimateByPublicToken)

export async function hasPublicEstimateAccess(lock: Extract<ShareLockCheck, { status: 'ok' }>) {
  if (!lock.passwordHash) return true
  const cookieValue = (await cookies()).get(ESTIMATE_UNLOCK_COOKIE)?.value
  return hasValidUnlock(cookieValue, lock.shareToken)
}

export async function publicEstimateMetadata(
  lock: ShareLockCheck,
  loadEstimate: () => Promise<ShareEstimateData | null>,
): Promise<Metadata> {
  const language = lock.status === 'missing' ? 'en' : lock.language
  const { t } = createTranslator(language)

  // Every branch sets its own openGraph so a link preview never inherits the
  // platform home page's title and url from the root layout.
  const plain = (title: string): Metadata => ({
    title: { absolute: title },
    openGraph: { title, type: 'website' },
    twitter: { card: 'summary_large_image', title },
  })

  if (lock.status === 'missing') return plain(t('Estimate Not Found'))
  if (lock.status === 'expired') return plain(t('This estimate link has expired'))

  // The content loader may expose project names and photos. Check the same
  // cookie as the page before calling it, including for crawlers and previews.
  if (!(await hasPublicEstimateAccess(lock))) {
    return plain(t('Protected estimate'))
  }

  const data = await loadEstimate()
  if (!data) return plain(t('Estimate Not Found'))

  const { estimate } = data
  const { t: tDocument } = createTranslator(
    isSupportedLanguage(estimate.language) ? estimate.language : language,
  )
  const title = tDocument('Estimate from {company}', { company: estimate.company.name })
  const description = tDocument('View estimate for {project}', { project: estimate.project.name })
  // Link previews (iMessage, WhatsApp, Slack) read og:title, not <title>: lead
  // with the estimate's own name and keep the sender in the description. This
  // replaces the root layout's openGraph, whose title, url and image describe
  // the platform home page. The image comes from the opengraph-image file next
  // to each page.
  const previewTitle = estimate.project.name?.trim() || title
  return {
    title: { absolute: title },
    description,
    openGraph: {
      title: previewTitle,
      description: title,
      type: 'website',
      siteName: estimate.company.name || undefined,
    },
    twitter: {
      card: 'summary_large_image',
      title: previewTitle,
      description: title,
    },
  }
}
