import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateDelivery } from './delivery-policy.mjs'

const monday = Date.parse('2026-12-07T15:00:00Z')
const hour = 60 * 60 * 1000

function candidate() {
  return {
    contact: {
      recipientId: 'owner-1',
      optedIn: true,
      verifiedRecipient: true,
      market: 'US',
      locale: 'en-US',
      suppression: 'clear',
      replyPaused: false,
      demoOrInternal: false,
      timeZone: 'America/New_York'
    },
    state: { workspaceExists: true, firstEstimateAt: null },
    episode: { id: 'signup-1', campaign: 'activation' },
    step: { id: 'activation-01', version: 1, dueAt: monday },
    history: [],
    now: monday
  }
}

test('allows only an opted-in verified recipient whose journey is still relevant', () => {
  const input = candidate()
  assert.deepEqual(evaluateDelivery(input), {
    action: 'claim', key: 'owner-1:activation:signup-1:activation-01:1'
  })
  for (const change of [
    { optedIn: false }, { verifiedRecipient: false }, { locale: 'pt-BR' },
    { demoOrInternal: true }, { suppression: 'unknown' }, { suppression: 'unsubscribed' },
    { suppression: 'hard_bounce' }, { suppression: 'complaint' }, { replyPaused: true }
  ]) {
    assert.equal(evaluateDelivery({ ...input, contact: { ...input.contact, ...change } }).action, 'skip')
  }
  assert.equal(evaluateDelivery({ ...input, state: { ...input.state, firstEstimateAt: monday } }).action, 'skip')
})

test('stops a share reminder when the recipient already shared or acted to share', () => {
  const input = candidate()
  input.episode = { id: 'first-estimate-1', campaign: 'share' }
  input.state = { firstEstimateAt: monday - 48 * hour, firstShareOrIntentAt: monday - hour }
  assert.deepEqual(evaluateDelivery(input), { action: 'skip', reason: 'ineligible' })
})

test('blocks a second send of the same step and waits for a higher-priority journey', () => {
  const input = candidate()
  assert.deepEqual(evaluateDelivery({ ...input, earlierEligibleCampaign: 'paid' }), {
    action: 'hold', reason: 'higher_priority_campaign'
  })
  const history = [{ key: 'owner-1:activation:signup-1:activation-01:1', sentAt: monday - hour }]
  assert.deepEqual(evaluateDelivery({ ...input, history }), { action: 'skip', reason: 'already_sent' })
})

test('applies 72-hour spacing across campaigns and the rolling seven-day cap', () => {
  const input = candidate()
  const history = [
    { key: 'first', sentAt: monday - 4 * 24 * hour },
    { key: 'second', sentAt: monday - 24 * hour }
  ]
  assert.deepEqual(evaluateDelivery({ ...input, history }), {
    action: 'schedule', sendAt: Date.parse('2026-12-10T15:00:00Z')
  })
})

test('rolls weekend sends to 10 a.m. in the recipient’s time zone across a DST transition', () => {
  const dueAt = Date.parse('2027-03-13T17:00:00Z')
  const input = candidate()
  input.contact.timeZone = 'America/Los_Angeles'
  input.step.dueAt = dueAt
  input.now = dueAt
  assert.deepEqual(evaluateDelivery(input), {
    action: 'schedule', sendAt: Date.parse('2027-03-15T17:00:00Z')
  })
})

test('admits a scheduled job that wakes slightly late and rejects a step past its cutoff', () => {
  const input = candidate()
  input.step.scheduledAt = monday
  assert.equal(evaluateDelivery({ ...input, now: monday + 5 * 60 * 1000 }).action, 'claim')
  assert.deepEqual(evaluateDelivery({ ...input, now: monday + 8 * 24 * hour }), {
    action: 'skip', reason: 'expired'
  })
})

test('suppresses reactivation when activity resumes or the previous series is still in cooldown', () => {
  const input = candidate()
  input.state.lastActivityAt = monday - 32 * 24 * hour
  input.episode = {
    id: 'inactivity-1',
    campaign: 'return',
    startedAt: monday - 2 * 24 * hour,
    inactiveSince: input.state.lastActivityAt,
    previousReactivationAt: monday - 70 * 24 * hour
  }
  assert.equal(evaluateDelivery(input).action, 'skip')
  input.episode.previousReactivationAt = null
  assert.equal(evaluateDelivery(input).action, 'claim')
  input.state.lastActivityAt = monday - hour
  assert.equal(evaluateDelivery(input).action, 'skip')
})
