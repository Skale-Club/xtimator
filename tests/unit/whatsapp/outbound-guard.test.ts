// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import {
  getWhatsAppPilotRecipientCount,
  getWhatsAppRollout,
  isWhatsAppIngressPhoneAllowed,
  isWhatsAppRolloutRecipientAllowed,
} from '@/lib/whatsapp/outbound-guard'

const company = '10000000-0000-4000-8000-000000000001'
const otherCompany = '10000000-0000-4000-8000-000000000002'
const phone = '+15555550100'

afterEach(() => vi.unstubAllEnvs())

it('closes production access without explicit rollout configuration', () => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('WHATSAPP_ROLLOUT', undefined)
  expect(getWhatsAppRollout()).toBe('off')
  expect(isWhatsAppIngressPhoneAllowed(phone)).toBe(false)
  expect(isWhatsAppRolloutRecipientAllowed(phone, company)).toBe(false)
})

it('allows only exact company and phone pairs in a pilot and closes again on rollback', () => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('WHATSAPP_ROLLOUT', 'pilot')
  vi.stubEnv('WHATSAPP_PILOT_RECIPIENTS', `${company}:${phone},invalid,${company}:${phone}`)
  expect(getWhatsAppPilotRecipientCount()).toBe(1)
  expect(isWhatsAppIngressPhoneAllowed(phone)).toBe(true)
  expect(isWhatsAppRolloutRecipientAllowed(phone, company)).toBe(true)
  expect(isWhatsAppRolloutRecipientAllowed(phone, otherCompany)).toBe(false)
  expect(isWhatsAppRolloutRecipientAllowed(phone)).toBe(false)
  vi.stubEnv('WHATSAPP_ROLLOUT', 'off')
  expect(isWhatsAppRolloutRecipientAllowed(phone, company)).toBe(false)
})
