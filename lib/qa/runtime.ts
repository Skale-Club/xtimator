const DEVELOPMENT_DATA_ORIGIN = 'https://prmqgcrnpuvpzruyzvuv.supabase.co'
const QA_PUBLIC_ORIGIN = 'https://127.0.0.1:9650'
const QA_WORKER_ORIGIN = 'http://127.0.0.1:9652'

function isDevelopmentDataOrigin(value: string | undefined): boolean {
  try {
    const url = new URL(value ?? '')
    return url.origin === DEVELOPMENT_DATA_ORIGIN && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash
  } catch {
    return false
  }
}

/** Only an explicitly isolated campaign using development data may narrow workers. */
export function isQaDevelopmentRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.XTIMATOR_QA_DEV !== '1') return false
  const publicData = env.NEXT_PUBLIC_SUPABASE_URL
  const upstream = env.DATA_API_UPSTREAM_URL ?? publicData
  const compiledCampaign = env.NODE_ENV === 'production' && env.XTIMATOR_QA_PRODUCTION_BUILD === '1' &&
    (env.GITHUB_ACTIONS === 'true' || env.XTIMATOR_QA_LOCAL === '1') &&
    env.APP_ORIGIN === QA_PUBLIC_ORIGIN && env.NEXT_PUBLIC_SITE_URL === QA_PUBLIC_ORIGIN &&
    env.INNGEST_SERVE_HOST === QA_WORKER_ORIGIN
  if ((!compiledCampaign && env.NODE_ENV !== 'development') || env.DATA_API_MODE !== 'supabase' ||
      env.NEXT_PUBLIC_AUTH_MODE !== 'owned' || !isDevelopmentDataOrigin(publicData) || !isDevelopmentDataOrigin(upstream)) {
    throw new Error('QA runtime is forbidden outside isolated Xtimator development')
  }
  return true
}

/** Undefined preserves ordinary configuration; QA never reads a real provider key. */
export function qaIntegrationKey(provider: string, env: NodeJS.ProcessEnv = process.env): string | null | undefined {
  if (!isQaDevelopmentRuntime(env)) return undefined
  return provider === 'openrouter' ? 'qa-synthetic-never-a-real-key' : null
}

/** Production builds may use fixture content only inside an isolated QA runtime. */
export function academyFixturesEnabledForRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ACADEMY_FIXTURES === '1' && (env.NODE_ENV !== 'production' || isQaDevelopmentRuntime(env))
}
