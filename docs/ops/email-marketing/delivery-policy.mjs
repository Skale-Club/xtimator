const hour = 60 * 60 * 1000
const day = 24 * hour
const fallbackTimeZone = 'America/New_York'
const campaignPriority = ['paid', 'share', 'activation', 'upgrade', 'return', 'lead', 'editorial']
const paidTiers = new Set(['pro', 'business'])

function marketingEligible(contact) {
  return contact.optedIn === true &&
    contact.verifiedRecipient === true &&
    contact.market === 'US' &&
    contact.locale === 'en-US' &&
    contact.suppression === 'clear' &&
    contact.replyPaused === false &&
    contact.demoOrInternal === false
}

function campaignEligible(campaign, state, episode, now) {
  switch (campaign) {
    case 'lead':
      return state.workspaceExists === false
    case 'activation':
      return state.workspaceExists === true && state.firstEstimateAt === null
    case 'share':
      return Number.isFinite(state.firstEstimateAt) && state.firstShareOrIntentAt === null
    case 'upgrade':
      return state.tier === 'free' &&
        state.introCreditsExhausted === true &&
        state.proOfferAvailable === true &&
        Number.isFinite(state.lastActivityAt) &&
        now - state.lastActivityAt <= 30 * day
    case 'paid':
      return paidTiers.has(state.tier) && state.paidEpisodeId === episode.id
    case 'return':
      return state.workspaceExists === true &&
        Number.isFinite(state.lastActivityAt) &&
        now - state.lastActivityAt >= 30 * day &&
        state.lastActivityAt === episode.inactiveSince &&
        (episode.previousReactivationAt === null ||
          (Number.isFinite(episode.previousReactivationAt) &&
            episode.startedAt - episode.previousReactivationAt >= 90 * day))
    case 'editorial':
      return episode.issueApproved === true && now <= episode.expiresAt
    default:
      return false
  }
}

function localParts(time, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23'
  })
  return Object.fromEntries(formatter.formatToParts(time)
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, Number(part.value)]))
}

function atTenLocal(date, timeZone) {
  const desiredWallTime = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 10)
  const wall = localParts(desiredWallTime, timeZone)
  const observedWallTime = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  return desiredWallTime + (desiredWallTime - observedWallTime)
}

function nextBusinessSend(earliest, timeZone) {
  const local = localParts(earliest, timeZone)
  const date = new Date(Date.UTC(local.year, local.month - 1, local.day))
  const todayAtTen = atTenLocal(date, timeZone)
  const todayIsBusinessDay = date.getUTCDay() >= 1 && date.getUTCDay() <= 5
  if (todayIsBusinessDay && earliest <= todayAtTen) return todayAtTen

  date.setUTCDate(date.getUTCDate() + [1, 1, 1, 1, 1, 3, 2][date.getUTCDay()])
  return atTenLocal(date, timeZone)
}

/**
 * Reference for Xphere's pre-send check. All timestamps use epoch milliseconds.
 * The contact, send history and current product state must be reloaded
 * under an address-level claim before the actual send.
 */
export function evaluateDelivery({ contact, state, episode, step, earlierEligibleCampaign, history, now }) {
  const { campaign } = episode
  const currentPriority = campaignPriority.indexOf(campaign)
  if (!marketingEligible(contact) || !campaignEligible(campaign, state, episode, now)) {
    return { action: 'skip', reason: 'ineligible' }
  }
  if (!Number.isFinite(now) || !Number.isFinite(step.dueAt) || !Array.isArray(history)) {
    return { action: 'hold', reason: 'incomplete_schedule_or_history' }
  }

  const earlierPriority = campaignPriority.indexOf(earlierEligibleCampaign)
  if (earlierPriority >= 0 && earlierPriority < currentPriority) {
    return { action: 'hold', reason: 'higher_priority_campaign' }
  }

  const key = [contact.recipientId, campaign, episode.id, step.id, step.version].join(':')
  if ([contact.recipientId, episode.id, step.id, step.version].some((part) => !part)) {
    return { action: 'hold', reason: 'incomplete_send_identity' }
  }
  if (history.some((send) => send.key === key)) {
    return { action: 'skip', reason: 'already_sent' }
  }
  if (history.some((send) => !Number.isFinite(send.sentAt) || send.sentAt > now)) {
    return { action: 'hold', reason: 'invalid_send_history' }
  }

  const cutoff = Math.min(step.dueAt + 7 * day, episode.expiresAt ?? Infinity)
  if (now > cutoff) return { action: 'skip', reason: 'expired' }

  const recent = history.map((send) => send.sentAt)
    .filter((sentAt) => sentAt > now - 7 * day)
    .sort((a, b) => b - a)
  const spacing = recent[0] === undefined ? step.dueAt : recent[0] + 72 * hour
  const rollingCap = recent[1] === undefined ? step.dueAt : recent[1] + 7 * day
  const earliest = Math.max(step.dueAt, spacing, rollingCap)
  // Allow a durable job to dispatch after 10:00 if it wakes a little late on its scheduled date.
  const scheduleFrom = Number.isFinite(step.scheduledAt) && step.scheduledAt >= earliest &&
    step.scheduledAt <= now && now - step.scheduledAt < hour ? step.scheduledAt : Math.max(now, earliest)

  let sendAt
  try {
    sendAt = nextBusinessSend(scheduleFrom, contact.timeZone || fallbackTimeZone)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return { action: 'hold', reason: 'invalid_time_zone' }
  }
  if (sendAt > cutoff) return { action: 'skip', reason: 'expired' }
  if (sendAt > now) return { action: 'schedule', sendAt }
  return { action: 'claim', key }
}
