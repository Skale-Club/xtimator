export type WhatsAppRollout = 'off' | 'pilot' | 'public'

export function getWhatsAppRollout(): WhatsAppRollout {
  if (process.env.NODE_ENV === 'test') return 'public'
  if (process.env.NODE_ENV === 'development') {
    return process.env.WHATSAPP_ALLOW_DEV_SEND === 'true' ? 'public' : 'off'
  }
  const mode = process.env.WHATSAPP_ROLLOUT
  return mode === 'pilot' || mode === 'public' ? mode : 'off'
}

function pilotRecipients() {
  return (process.env.WHATSAPP_PILOT_RECIPIENTS ?? '').split(',').map((value) => value.trim())
    .filter((value) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:\+[1-9]\d{6,14}$/i.test(value))
}

export function getWhatsAppPilotRecipientCount(): number {
  return new Set(pilotRecipients()).size
}

/** Pilot entries are comma-separated company UUID and E.164 phone pairs. */
export function isWhatsAppRolloutRecipientAllowed(phone: string, companyId?: string | null): boolean {
  const mode = getWhatsAppRollout()
  if (mode === 'public') return true
  if (mode === 'off' || !companyId) return false
  const e164 = phone.startsWith('+') ? phone : `+${phone}`
  return /^\+[1-9]\d{6,14}$/.test(e164) && pilotRecipients().includes(`${companyId}:${e164}`)
}

/** Preflight only. Processing must still check the resolved company and phone pair. */
export function isWhatsAppIngressPhoneAllowed(phone: string): boolean {
  const mode = getWhatsAppRollout()
  if (mode !== 'pilot') return mode === 'public'
  const e164 = phone.startsWith('+') ? phone : `+${phone}`
  return /^\+[1-9]\d{6,14}$/.test(e164) && pilotRecipients().some((entry) => entry.endsWith(`:${e164}`))
}

export function isWhatsAppOutboundBlocked(): boolean {
  return getWhatsAppRollout() === 'off'
}

/** Log a blocked send with the message kind and the last 4 digits only. */
export function logOutboundBlocked(kind: string, recipient?: string): void {
  console.info(
    `[WhatsApp] outbound blocked by rollout (type=${kind}${
      recipient ? `, to=...${recipient.slice(-4)}` : ''
    })`
  )
}
