// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getWhatsAppProviderReadiness } from '@/lib/whatsapp/provider-readiness'

const callback = 'https://example.com/api/webhooks/whatsapp'
const fetchMock = vi.fn()
const appHook = {
  object: 'whatsapp_business_account', callback_url: callback, active: true,
  fields: [{ name: 'messages' }, { name: 'message_template_status_update' }],
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('APP_ORIGIN', 'https://example.com')
  vi.stubEnv('META_WHATSAPP_APP_ID', '111')
  vi.stubEnv('META_WHATSAPP_APP_SECRET', 'mock-secret')
})

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('verifies the active callback, both fields and WABA subscription, then caches the result', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ data: [appHook] }))
    .mockResolvedValueOnce(Response.json({ data: [{ whatsapp_business_api_data: { id: '111' } }] }))
  const config = { wabaId: '221', accessToken: 'mock-token' }
  await expect(getWhatsAppProviderReadiness(config)).resolves.toMatchObject({ status: 'verified', checkedAt: expect.any(String) })
  await expect(getWhatsAppProviderReadiness(config)).resolves.toMatchObject({ status: 'verified' })
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/111\/subscriptions$/), expect.objectContaining({ method: 'GET' }))
  expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/221\/subscribed_apps$/), expect.objectContaining({ method: 'GET' }))
})

it('does not accept a WABA override pointing to a different callback', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ data: [appHook] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: '111', override_callback_uri: 'https://other.example.com' }] }))
  await expect(getWhatsAppProviderReadiness({ wabaId: '222', accessToken: 'mock-token' })).resolves.toMatchObject({ status: 'mismatch' })
})

it('reports unknown if Meta denies the read', async () => {
  fetchMock.mockResolvedValue(Response.json({}, { status: 403 }))
  const config = { wabaId: '223', accessToken: 'mock-token' }
  await expect(getWhatsAppProviderReadiness(config)).resolves.toMatchObject({ status: 'unknown', checkedAt: expect.any(String) })
})

it('discovers the application linked to the integration token when no app ID is configured', async () => {
  vi.stubEnv('META_WHATSAPP_APP_ID', undefined)
  fetchMock.mockResolvedValueOnce(Response.json({ id: '211' }))
    .mockResolvedValueOnce(Response.json({ data: [appHook] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: '211' }] }))
  const config = { wabaId: '224', accessToken: 'mock-token' }
  await expect(getWhatsAppProviderReadiness(config)).resolves.toMatchObject({ status: 'verified' })
  expect(fetchMock).toHaveBeenNthCalledWith(1, expect.stringMatching(/\/app\?fields=id$/), expect.objectContaining({ method: 'GET' }))
})
