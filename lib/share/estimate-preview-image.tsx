import 'server-only'

import { readFile } from 'fs/promises'
import path from 'path'
import { ImageResponse } from 'next/og'
import { resolvePdfLogo } from '@/lib/pdf/resolve-pdf-logo'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { createTranslator } from '@/lib/i18n/translator'
import { isSupportedLanguage } from '@/lib/i18n/resolve-estimate-language'
import type { ShareEstimateData, ShareLockCheck } from '@/lib/queries/share'
import { hasPublicEstimateAccess } from '@/app/estimate/[token]/public-data'

// The link-preview card (og:image) for a public estimate: what iMessage,
// WhatsApp, Slack and e-mail clients show under a pasted estimate link.
//
// Privacy follows the page metadata: the estimate name only appears when the
// estimate is reachable without a password. A protected link shows the
// company's own branding (already public on its unlock form) and nothing about
// the job; a missing or expired link shows a neutral card.

export const ESTIMATE_PREVIEW_SIZE = { width: 1200, height: 630 }
export const ESTIMATE_PREVIEW_CONTENT_TYPE = 'image/png'
export const ESTIMATE_PREVIEW_ALT = 'Estimate preview'

const HEX = /^#[0-9a-f]{6}$/i

type PreviewCard = {
  label: string
  title: string
  companyName: string | null
  logo: string | null
  brandColor: string
}

async function loadInter() {
  const dir = path.join(process.cwd(), 'public/fonts/inter')
  try {
    const [regular, bold] = await Promise.all([
      readFile(path.join(dir, 'Inter-Regular.ttf')),
      readFile(path.join(dir, 'Inter-Bold.ttf')),
    ])
    return [
      { name: 'Inter', data: regular, weight: 400 as const, style: 'normal' as const },
      { name: 'Inter', data: bold, weight: 700 as const, style: 'normal' as const },
    ]
  } catch {
    // Missing font files fall back to the renderer's built-in font.
    return undefined
  }
}

function brandColorOf(value: string | null | undefined): string {
  return value && HEX.test(value) ? value : SYSTEM_COLORS.primary
}

/** Long names shrink so the card never cuts a word mid-line on two lines. */
function titleSize(title: string): number {
  if (title.length <= 28) return 76
  if (title.length <= 48) return 64
  if (title.length <= 80) return 52
  return 44
}

function clamp(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean
}

export async function buildEstimatePreviewCard(
  lock: ShareLockCheck,
  loadEstimate: () => Promise<ShareEstimateData | null>,
): Promise<PreviewCard> {
  const fallbackLanguage = lock.status === 'missing' ? 'en' : lock.language
  const { t } = createTranslator(fallbackLanguage)
  const neutral: PreviewCard = {
    label: t('Estimate'),
    title: t('Estimate'),
    companyName: null,
    logo: null,
    brandColor: SYSTEM_COLORS.primary,
  }

  if (lock.status !== 'ok') return neutral

  if (!(await hasPublicEstimateAccess(lock))) {
    return {
      label: t('Estimate'),
      title: t('Protected estimate'),
      companyName: lock.branding.companyName || null,
      logo: await resolvePdfLogo(lock.branding.logoUrl),
      brandColor: brandColorOf(lock.branding.brandColor),
    }
  }

  const data = await loadEstimate()
  if (!data) return neutral

  const { estimate } = data
  const { t: tDocument } = createTranslator(
    isSupportedLanguage(estimate.language) ? estimate.language : fallbackLanguage,
  )
  const projectName = estimate.project.name?.trim()
  return {
    label: tDocument('Estimate'),
    title: projectName || tDocument('Estimate from {company}', { company: estimate.company.name }),
    companyName: estimate.company.name || null,
    logo: await resolvePdfLogo(estimate.company.logo_url),
    brandColor: brandColorOf(estimate.company.brand_primary_color),
  }
}

export async function renderEstimatePreviewImage(card: PreviewCard): Promise<ImageResponse> {
  const fonts = await loadInter()
  const title = clamp(card.title, 110)
  const companyName = card.companyName ? clamp(card.companyName, 60) : null

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: '#ffffff',
          fontFamily: fonts ? 'Inter' : undefined,
        }}
      >
        <div style={{ display: 'flex', height: 16, backgroundColor: card.brandColor }} />
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            flexGrow: 1,
            padding: '64px 80px 72px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 28, height: 112 }}>
            {card.logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={card.logo}
                height={112}
                style={{ maxWidth: 360, height: 112, objectFit: 'contain' }}
                alt=""
              />
            ) : null}
            {companyName ? (
              <div style={{ display: 'flex', fontSize: 40, fontWeight: 700, color: '#18181b' }}>
                {companyName}
              </div>
            ) : null}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div
              style={{
                display: 'flex',
                fontSize: 30,
                fontWeight: 700,
                letterSpacing: 4,
                textTransform: 'uppercase',
                color: card.brandColor,
              }}
            >
              {card.label}
            </div>
            <div
              style={{
                display: 'flex',
                fontSize: titleSize(title),
                fontWeight: 700,
                lineHeight: 1.1,
                color: '#09090b',
              }}
            >
              {title}
            </div>
          </div>
        </div>
      </div>
    ),
    { ...ESTIMATE_PREVIEW_SIZE, fonts },
  )
}
