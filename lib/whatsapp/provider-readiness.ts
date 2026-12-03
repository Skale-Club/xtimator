import 'server-only'
import { createHash } from 'node:crypto'
import { getCanonicalBaseUrl } from '@/lib/utils/site-url'

type ProviderReadiness = {
  status: 'verified' | 'mismatch' | 'unknown'
  checkedAt: string | null
}

interface SubscriptionPayload<T> {
  data?: T[]
  paging?: { next?: string }
}

interface AppSubscription {
  object?: string
  callback_url?: string
  active?: boolean
  fields?: Array<{ name?: string } | string>
}

interface WabaSubscription {
  id?: string
  whatsapp_business_api_data?: { id?: string }
  override_callback_uri?: string
}

const REQUIRED_FIELDS = ['messages', 'message_template_status_update']
const CACHE_TTL_MS = 5 * 60_000
let cached: { key: string; expiresAt: number; result: Promise<ProviderReadiness> } | null = null

async function readGraph<T>(url: string, token: string): Promise<T | null> {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(4_000),
    cache: 'no-store',
    redirect: 'error',
  })
  if (!response.ok) return null
  return await response.json() as T
}

/** Read the app's subscriptions and confirm that the configured WABA uses that app. */
export function getWhatsAppProviderReadiness(config: {
  accessToken: string | null
  wabaId: string | null
}): Promise<ProviderReadiness> {
  const appId = process.env.META_WHATSAPP_APP_ID?.trim() || undefined
  const appSecret = process.env.META_WHATSAPP_APP_SECRET
  const version = process.env.META_WHATSAPP_API_VERSION ?? 'v21.0'
  const { accessToken, wabaId } = config
  const callback = `${getCanonicalBaseUrl()}/api/webhooks/whatsapp`
  if ((appId && !/^\d+$/.test(appId)) || !appSecret || !accessToken || !wabaId || !/^\d+$/.test(wabaId) || !/^v\d+\.\d+$/.test(version)) {
    return Promise.resolve({ status: 'unknown', checkedAt: null })
  }
  const now = Date.now()
  const key = createHash('sha256').update(JSON.stringify([appId, wabaId, accessToken, appSecret, callback, version])).digest('hex')
  if (cached?.key === key && cached.expiresAt > now) return cached.result
  const checkedAt = new Date(now).toISOString()
  const base = `https://graph.facebook.com/${version}`
  const result = (async (): Promise<ProviderReadiness> => {
    const resolvedAppId = appId ?? (await readGraph<{ id?: string }>(`${base}/app?fields=id`, accessToken))?.id
    if (!resolvedAppId || !/^\d+$/.test(resolvedAppId)) return { status: 'unknown', checkedAt }
    const [appPayload, wabaPayload] = await Promise.all([
      readGraph<SubscriptionPayload<AppSubscription>>(`${base}/${resolvedAppId}/subscriptions`, `${resolvedAppId}|${appSecret}`),
      readGraph<SubscriptionPayload<WabaSubscription>>(`${base}/${wabaId}/subscribed_apps`, accessToken),
    ])
    if (!Array.isArray(appPayload?.data) || !Array.isArray(wabaPayload?.data)) return { status: 'unknown', checkedAt }
    const appSubscription = appPayload.data.find(item => item?.object === 'whatsapp_business_account')
    const wabaSubscription = wabaPayload.data.find(item => (item?.whatsapp_business_api_data?.id ?? item?.id) === resolvedAppId)
    if ((!appSubscription && appPayload.paging?.next) || (!wabaSubscription && wabaPayload.paging?.next)) {
      return { status: 'unknown', checkedAt }
    }
    const fields = Array.isArray(appSubscription?.fields)
      ? appSubscription.fields.map(field => typeof field === 'string' ? field : field?.name)
      : []
    const confirmed = appSubscription?.active === true && appSubscription.callback_url === callback &&
      wabaSubscription != null && (!wabaSubscription.override_callback_uri || wabaSubscription.override_callback_uri === callback) &&
      REQUIRED_FIELDS.every(field => fields.includes(field))
    return { status: confirmed ? 'verified' : 'mismatch', checkedAt }
  })().catch((): ProviderReadiness => ({ status: 'unknown', checkedAt }))
  cached = { key, expiresAt: now + CACHE_TTL_MS, result }
  return result
}
