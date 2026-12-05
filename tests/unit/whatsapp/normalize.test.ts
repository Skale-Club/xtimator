import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Quick task 260603-lrf — Task 1.
 *
 * normalizeMessage(msg, companyId, supabase) → { text, kind, ok, reason? }
 * Reuses transcribeAudioOR / analyzePhotoOR (same provider path as
 * estimate-graph.ts) and downloadWhatsAppMedia. Never throws — failures return
 * ok:false with a reason so the intent router can fall back gracefully.
 */

const mockTranscribe = vi.fn()
const mockAnalyzePhoto = vi.fn()
const mockDownload = vi.fn()
const mockPhotoPolicy = vi.fn()
vi.mock('@/lib/billing/plan-features', () => ({ getJobPhotoPolicy: (...args: unknown[]) => mockPhotoPolicy(...args) }))

vi.mock('@/lib/ai/openrouter-client', () => ({
  transcribeAudioOR: (...args: unknown[]) => mockTranscribe(...args),
  analyzePhotoOR: (...args: unknown[]) => mockAnalyzePhoto(...args),
}))

vi.mock('@/lib/whatsapp/client', () => ({
  downloadWhatsAppMedia: (...args: unknown[]) => mockDownload(...args),
}))

// Phase 2a: the media debit is observed here; the ledger itself is covered by credits.test.ts.
const mockDebitMedia = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/whatsapp/credits', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/whatsapp/credits')>()
  return { ...actual, debitWhatsAppMedia: (...a: unknown[]) => mockDebitMedia(...a) }
})

import { normalizeMessage } from '@/lib/whatsapp/normalize'
import { waAttemptId } from '@/lib/whatsapp/credits'
import type { WhatsAppMessage } from '@/lib/whatsapp/types'

const supabase = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  mockPhotoPolicy.mockResolvedValue({ allowed: true })
})

describe('normalizeMessage', () => {
  it('does not download or run vision if the plan blocks job photos', async () => {
    mockPhotoPolicy.mockResolvedValueOnce({ allowed: false })
    const result = await normalizeMessage({
      id: 'blocked-photo', timestamp: '1', type: 'image', image: { id: 'photo-id', mime_type: 'image/jpeg' },
    }, 'company-1', supabase)
    expect(result.reason).toBe('photo_plan_required')
    expect(mockDownload).not.toHaveBeenCalled()
    expect(mockAnalyzePhoto).not.toHaveBeenCalled()
  })

  it('Test 1: text passthrough returns body unchanged', async () => {
    const msg: WhatsAppMessage = {
      id: 'm1',
      from: '1555',
      timestamp: '1',
      type: 'text',
      text: { body: 'replace kitchen cabinets' },
    }
    const result = await normalizeMessage(msg, 'company-1', supabase)
    expect(result).toEqual({ text: 'replace kitchen cabinets', kind: 'text', ok: true })
    expect(mockTranscribe).not.toHaveBeenCalled()
    expect(mockDebitMedia).not.toHaveBeenCalled() // text costs nothing
  })

  it('Test 2: audio path calls transcribeAudioOR with m4a when mime is audio/mp4', async () => {
    mockDownload.mockResolvedValue(Buffer.from('audio-bytes'))
    // Phase 167 (BILL-05): transcribeAudioOR resolves { text, servedBy }.
    mockTranscribe.mockResolvedValue({ text: 'transcribed text', servedBy: 'primary' })
    const msg: WhatsAppMessage = {
      id: 'm2',
      from: '1555',
      timestamp: '1',
      type: 'audio',
      audio: { id: 'media-a', mime_type: 'audio/mp4' },
    }
    const result = await normalizeMessage(msg, 'company-1', supabase)

    expect(mockDownload).toHaveBeenCalledWith('media-a')
    // ext must be remapped mp4 → m4a for Whisper
    expect(mockTranscribe).toHaveBeenCalledTimes(1)
    expect(mockTranscribe.mock.calls[0][1]).toBe('m4a')
    expect(result).toEqual({ text: 'transcribed text', kind: 'audio', ok: true })
  })

  it('Test 2a: audio transcription is attributed to the tenant (costContext carries companyId)', async () => {
    mockDownload.mockResolvedValue(Buffer.from('audio-bytes'))
    mockTranscribe.mockResolvedValue({ text: 'hi', servedBy: 'primary' })
    const msg: WhatsAppMessage = {
      id: 'm2a',
      from: '1555',
      timestamp: '1',
      type: 'audio',
      audio: { id: 'media-a2', mime_type: 'audio/ogg' },
    }
    await normalizeMessage(msg, 'company-1', supabase)
    // Phase 2a: the cost context also carries the per-message attemptId (the debit read-back key).
    expect(mockTranscribe.mock.calls[0][3]).toEqual({
      companyId: 'company-1',
      attemptId: waAttemptId('m2a'),
    })
  })

  it('Test 2c: a read voice note is debited once as audio under its wamid', async () => {
    mockDownload.mockResolvedValue(Buffer.from('audio-bytes'))
    mockTranscribe.mockResolvedValue({ text: 'hello', servedBy: 'primary' })
    const msg: WhatsAppMessage = {
      id: 'wamid.voice',
      from: '1555',
      timestamp: '1',
      type: 'audio',
      audio: { id: 'media-v', mime_type: 'audio/ogg' },
    }
    await normalizeMessage(msg, 'company-1', supabase)
    expect(mockDebitMedia).toHaveBeenCalledTimes(1)
    expect(mockDebitMedia).toHaveBeenCalledWith({
      companyId: 'company-1',
      wamid: 'wamid.voice',
      kind: 'audio',
    })
  })

  it('Test 2d: an unreadable voice note (transcription failed) is not debited', async () => {
    mockDownload.mockResolvedValue(Buffer.from('a'))
    mockTranscribe.mockRejectedValue(new Error('whisper down'))
    const msg: WhatsAppMessage = {
      id: 'wamid.bad',
      from: '1555',
      timestamp: '1',
      type: 'audio',
      audio: { id: 'media-b', mime_type: 'audio/ogg' },
    }
    await normalizeMessage(msg, 'company-1', supabase)
    expect(mockDebitMedia).not.toHaveBeenCalled()
  })

  it('Test 2b: audio with codec param strips the codec before splitting', async () => {
    mockDownload.mockResolvedValue(Buffer.from('audio-bytes'))
    mockTranscribe.mockResolvedValue({ text: 'hi', servedBy: 'primary' })
    const msg: WhatsAppMessage = {
      id: 'm2b',
      from: '1555',
      timestamp: '1',
      type: 'audio',
      audio: { id: 'media-b', mime_type: 'audio/ogg; codecs=opus' },
    }
    await normalizeMessage(msg, 'company-1', supabase)
    expect(mockTranscribe.mock.calls[0][1]).toBe('ogg')
  })

  it('Test 3: photo path calls analyzePhotoOR with base64 and includes caption', async () => {
    mockDownload.mockResolvedValue(Buffer.from('img-bytes'))
    mockAnalyzePhoto.mockResolvedValue('a broken tile floor')
    const msg: WhatsAppMessage = {
      id: 'm3',
      from: '1555',
      timestamp: '1',
      type: 'image',
      image: { id: 'media-i', mime_type: 'image/jpeg', caption: 'see this' },
    }
    const result = await normalizeMessage(msg, 'company-1', supabase)

    expect(mockDownload).toHaveBeenCalledWith('media-i')
    expect(mockAnalyzePhoto).toHaveBeenCalledTimes(1)
    expect(mockAnalyzePhoto.mock.calls[0][0]).toBe(Buffer.from('img-bytes').toString('base64'))
    expect(mockAnalyzePhoto.mock.calls[0][1]).toBe('image/jpeg')
    expect(result.kind).toBe('photo')
    expect(result.ok).toBe(true)
    // caption is included in the normalized text
    expect(result.text).toContain('see this')
    expect(result.text).toContain('a broken tile floor')
    // Phase 2a: vision is attributed to the tenant + per-message attempt and debited as a photo.
    expect(mockAnalyzePhoto.mock.calls[0][3]).toEqual({
      companyId: 'company-1',
      attemptId: waAttemptId('m3'),
    })
    expect(mockDebitMedia).toHaveBeenCalledTimes(1)
    expect(mockDebitMedia).toHaveBeenCalledWith({ companyId: 'company-1', wamid: 'm3', kind: 'photo' })
  })

  it('Test 4: download failure returns ok:false (no throw)', async () => {
    mockDownload.mockRejectedValue(new Error('media gone'))
    const msg: WhatsAppMessage = {
      id: 'm4',
      from: '1555',
      timestamp: '1',
      type: 'audio',
      audio: { id: 'media-x', mime_type: 'audio/ogg' },
    }
    const result = await normalizeMessage(msg, 'company-1', supabase)
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('audio')
    expect(result.reason).toBeTruthy()
  })

  it('Test 4b: transcription failure returns ok:false (no throw)', async () => {
    mockDownload.mockResolvedValue(Buffer.from('a'))
    mockTranscribe.mockRejectedValue(new Error('whisper down'))
    const msg: WhatsAppMessage = {
      id: 'm4b',
      from: '1555',
      timestamp: '1',
      type: 'audio',
      audio: { id: 'media-y', mime_type: 'audio/ogg' },
    }
    const result = await normalizeMessage(msg, 'company-1', supabase)
    expect(result.ok).toBe(false)
    expect(result.reason).toBeTruthy()
  })

  it('unsupported type returns kind unknown, ok false', async () => {
    const msg: WhatsAppMessage = {
      id: 'm5',
      from: '1555',
      timestamp: '1',
      type: 'sticker',
    }
    const result = await normalizeMessage(msg, 'company-1', supabase)
    expect(result.kind).toBe('unknown')
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('unsupported_type')
  })
})

describe('normalizeMessage - Phase 4 message types (shared policy)', () => {
  const base = { id: 'mp', from: '1555', timestamp: '1' }

  it('interactive button reply is the owner text', async () => {
    const result = await normalizeMessage(
      {
        ...base,
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'c', title: 'Confirm' } },
      },
      'company-1',
      supabase
    )
    expect(result).toEqual({ text: 'Confirm', kind: 'text', ok: true })
  })

  it('legacy quick-reply button text is the owner text', async () => {
    const result = await normalizeMessage({ ...base, type: 'button', button: { text: 'Cancel' } }, 'c', supabase)
    expect(result).toEqual({ text: 'Cancel', kind: 'text', ok: true })
  })

  it('location becomes "Job location" context text', async () => {
    const result = await normalizeMessage(
      { ...base, type: 'location', location: { latitude: 28.5, longitude: -81.3, name: 'Site', address: '1 Main St' } },
      'c',
      supabase
    )
    expect(result.ok).toBe(true)
    expect(result.text).toBe('Job location: Site, 1 Main St (28.5,-81.3)')
  })

  it('shared contact becomes "Client" context text', async () => {
    const result = await normalizeMessage(
      {
        ...base,
        type: 'contacts',
        contacts: [{ name: { formatted_name: 'John Smith' }, phones: [{ wa_id: '15552223333' }] }],
      },
      'c',
      supabase
    )
    expect(result.text).toBe('Client: John Smith, +15552223333')
  })

  it('video and document are not processed', async () => {
    for (const type of ['video', 'document'] as const) {
      const result = await normalizeMessage({ ...base, type }, 'c', supabase)
      expect(result).toMatchObject({ ok: false, reason: 'unsupported_type' })
    }
    expect(mockDownload).not.toHaveBeenCalled()
  })

  it('an over-limit audio/photo returns reason too_large (no transcription / vision)', async () => {
    const { MediaTooLargeError } = await import('@/lib/whatsapp/message-policy')
    mockDownload.mockRejectedValueOnce(new MediaTooLargeError('audio', 20_000_000))
    const audio = await normalizeMessage(
      { ...base, type: 'audio', audio: { id: 'big', mime_type: 'audio/ogg' } },
      'c',
      supabase
    )
    expect(audio).toEqual({ text: '', kind: 'audio', ok: false, reason: 'too_large' })

    mockDownload.mockRejectedValueOnce(new MediaTooLargeError('image', 20_000_000))
    const photo = await normalizeMessage(
      { ...base, type: 'image', image: { id: 'big', mime_type: 'image/jpeg' } },
      'c',
      supabase
    )
    expect(photo).toEqual({ text: '', kind: 'photo', ok: false, reason: 'too_large' })
    expect(mockTranscribe).not.toHaveBeenCalled()
    expect(mockAnalyzePhoto).not.toHaveBeenCalled()
    expect(mockDebitMedia).not.toHaveBeenCalled()
  })
})
