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

  if (lock.status === 'missing') return { title: { absolute: t('Estimate Not Found') } }
  if (lock.status === 'expired') return { title: { absolute: t('This estimate link has expired') } }

  // The content loader may expose project names and photos. Check the same
  // cookie as the page before calling it, including for crawlers and previews.
  if (!(await hasPublicEstimateAccess(lock))) {
    return { title: { absolute: t('Protected estimate') } }
  }

  const data = await loadEstimate()
  if (!data) return { title: { absolute: t('Estimate Not Found') } }

  const { estimate } = data
  const { t: tDocument } = createTranslator(
    isSupportedLanguage(estimate.language) ? estimate.language : language,
  )
  return {
    title: { absolute: tDocument('Estimate from {company}', { company: estimate.company.name }) },
    description: tDocument('View estimate for {project}', { project: estimate.project.name }),
  }
}
