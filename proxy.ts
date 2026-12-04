import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { banRemainingMs, checkTrap, clientIpFromHeaders } from '@/lib/security/bot-defense'
import { getDemoAppOrigin } from '@/lib/demo/config'
import { classifyDemoEntryRequest, getRequestOrigin } from '@/lib/demo/session'
import { getCanonicalBaseUrl } from '@/lib/utils/site-url'
import { ownedAuthEnabled } from '@/lib/auth/mode'
import { ownedRequestClaims } from '@/lib/auth/owned-proxy'
import { TWA_COOKIE_MAX_AGE, TWA_COOKIE_NAME, TWA_COOKIE_VALUE, hasTwaLaunchSignal } from '@/lib/pwa/twa-signal'
import {
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_OPTIONS,
  readReferralParam,
  serializeReferralCookie,
} from '@/lib/affiliates/attribution'

const PROTECTED_ROUTE_PREFIXES = [
  '/dashboard',
  '/onboarding',
  // Pre-launch audit fix: '/estimate' used to be listed here, but the ONLY
  // route that ever lived at that literal URL prefix is app/estimate/[token]
  // — the PUBLIC share-link page a business sends to its clients (rendered
  // in a forced-light layout with noindex robots specifically for logged-out
  // viewing; see app/estimate/[token]/layout.tsx). The PUBLIC_PREFIXES
  // exemption below only ever matched '/estimate/public', a folder that has
  // never existed in app/ — so every anonymous visit to a share link was
  // 307-redirected to /?auth=login by this middleware, silently breaking the
  // core "send an estimate link to a client" flow for anyone not already
  // signed in. There is no authenticated content under '/estimate' to
  // protect, so it's removed entirely rather than special-cased.
  '/company',
  '/team',
  '/settings',
  '/integrations',
  '/api',
] as const

const PUBLIC_EXACT_ROUTES = ['/', '/callback'] as const

const TELEGRAM_BLOG_WEBHOOK = '/api/blog/telegram/webhook'

/** Token-authenticated client endpoints (exact shapes only, uuid ids). */
const PUBLIC_SIGNING_ROUTE =
  /^\/api\/(?:estimates\/[0-9a-f-]{36}\/(?:sign|pdf|attachments\/[0-9a-f-]{36})|change-orders\/[0-9a-f-]{36}\/(?:sign|pdf))$/i

const PUBLIC_PREFIXES = ['/icon', '/apple-icon', '/manifest.webmanifest'] as const

export function isPublicRoute(pathname: string): boolean {
  // Always return a JSON session status to a foreground check, including after
  // expiry. Keep it out of the claim-free routes so valid sessions still renew.
  if (pathname === '/api/auth/keepalive') return true
  if (isOwnedAuthEntry(pathname)) return true
  if (PUBLIC_EXACT_ROUTES.includes(pathname as (typeof PUBLIC_EXACT_ROUTES)[number])) {
    return true
  }
  if (pathname === '/api/cron' || pathname.startsWith('/api/cron/')) {
    return true
  }
  // Localhost-only dev sign-in (app/api/dev/login) - it guards itself too.
  if (pathname === '/api/dev/login' && process.env.NODE_ENV === 'development') {
    return true
  }
  // Stripe (and other) webhooks verify authenticity via signature header — must
  // bypass session auth so Stripe's delivery reaches the handler without redirect.
  if (pathname.startsWith('/api/webhooks/')) {
    return true
  }
  // The blog's Telegram approval webhook lives outside /api/webhooks/ but is the
  // same kind of endpoint: Telegram never has a session, and the route checks
  // X-Telegram-Bot-Api-Secret-Token itself before reading the body. Without this
  // exemption every approval tap was 307'd to /?auth=login and silently lost.
  if (pathname === TELEGRAM_BLOG_WEBHOOK) {
    return true
  }
  // Inngest invokes background functions (transcribe, generate-estimate,
  // analyze-photos, notify, crons, xphere sync) via SIGNED requests — the serve
  // handler verifies X-Inngest-Signature against INNGEST_SIGNING_KEY, so there is
  // no Supabase session to redirect on. Without this bypass, Inngest's sync +
  // invoke requests get 307'd to /?auth=login and NO background job ever runs
  // (this silently broke the whole pipeline for ~11 days after '/api' entered the
  // protected prefixes). Same rationale as the webhook/cron exemptions above.
  if (pathname === '/api/inngest' || pathname.startsWith('/api/inngest/')) {
    return true
  }
  // Pre-launch audit fix: /api/health exposes only booleans + a commit sha
  // (no PII/secrets — see app/api/health/route.ts) and is meant to be probed
  // anonymously by the Docker HEALTHCHECK and external uptime monitors. Without
  // this exemption it 307-redirects to /?auth=login for any unauthenticated
  // caller, so no external monitor (or the compose healthcheck) can ever reach it.
  // The prefix also covers /api/health/live (the dependency-free LIVENESS probe
  // the orchestrator uses to route traffic) and any future /api/health/* probe —
  // all must answer 200 anonymously or the container is (falsely) unhealthy.
  if (pathname === '/api/health' || pathname.startsWith('/api/health/')) {
    return true
  }
  // Browsers POST CSP violation reports here unauthenticated (no session to
  // check against) — see app/api/csp-report/route.ts.
  if (pathname === '/api/csp-report') {
    return true
  }
  // Phase 193-01 — anonymous share-page visitors POST engagement beacons
  // here (sendBeacon/fetch keepalive, no Supabase session). Without this
  // exemption every beacon 307s to /?auth=login and is silently dropped —
  // see app/api/track/estimate/route.ts.
  if (pathname === '/api/track/estimate') {
    return true
  }
  // /api/mcp authenticates every request itself via RFC 6750 Bearer tokens
  // (lib/mcp/auth.ts) — it has no Supabase session concept. Without this
  // exemption, an MCP client's unauthenticated discovery request gets a 307 to
  // the login page instead of the RFC-9728-compliant 401 + WWW-Authenticate
  // challenge the MCP spec expects, breaking the OAuth discovery flow entirely.
  if (pathname === '/api/mcp' || pathname.startsWith('/api/mcp/')) {
    return true
  }
  // The client signs from the public page with no session: these handlers
  // authenticate the request themselves with the share token in the body (sign)
  // or the ?token= query / an owner session (PDF). Without this
  // exemption an anonymous POST to /api/estimates/{id}/sign got a 307 to
  // /?auth=login, so online signing never reached the route.
  if (PUBLIC_SIGNING_ROUTE.test(pathname)) {
    return true
  }
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export function isProtectedRoute(pathname: string): boolean {
  return PROTECTED_ROUTE_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

/**
 * Quick-260909-eul — collapse the `www.` alias into the canonical host.
 *
 * Both `www.xtimator.com` and `xtimator.com` are served by this container and
 * cookies are host-scoped, so a session created on `www` was invisible on the
 * apex: the OAuth callback (which redirects to APP_ORIGIN) and every absolute
 * link built from getCanonicalBaseUrl() landed the user on a host with no
 * cookies → /?auth=login → "I had to log in twice". One cookie jar, one host.
 *
 * Returns the absolute redirect target, or null when no redirect applies.
 * ONLY the exact `www.` + canonical hostname alias is redirected — localhost,
 * the demo host, tenant custom domains and anything else pass through — and
 * only when the canonical base is https (never in http dev).
 */
export function getCanonicalHostRedirect(
  requestOrigin: string,
  pathname: string,
  search: string,
  canonicalBase: string
): string | null {
  let req: URL
  let canon: URL
  try {
    req = new URL(requestOrigin)
    canon = new URL(canonicalBase)
  } catch {
    return null
  }
  if (canon.protocol !== 'https:') return null
  if (req.hostname.toLowerCase() !== `www.${canon.hostname.toLowerCase()}`) return null
  return `${canon.origin}${pathname}${search}`
}

/**
 * Machine-to-machine API routes that authenticate via their OWN mechanism
 * (Stripe/webhook signatures, Inngest's X-Inngest-Signature, cron's CRON_SECRET
 * bearer) or are fully public (health probes, browser CSP reports). They NEVER
 * read a Supabase session, so they must not pay the getClaims() round-trip on
 * every hit. This is a strict SUBSET of isPublicRoute — kept deliberately narrow
 * (no '/', no '/api/mcp' whose 401 challenge flow still runs through the client)
 * so only clearly claim-free paths short-circuit.
 */
function isClaimFreeApiRoute(pathname: string): boolean {
  return (
    isOwnedAuthEntry(pathname) ||
    pathname === '/api/webhooks' || pathname.startsWith('/api/webhooks/') ||
    pathname === TELEGRAM_BLOG_WEBHOOK ||
    pathname === '/api/inngest' || pathname.startsWith('/api/inngest/') ||
    pathname === '/api/cron' || pathname.startsWith('/api/cron/') ||
    pathname === '/api/health' || pathname.startsWith('/api/health/') ||
    pathname === '/api/csp-report' ||
    // SEED-059 same-origin Data API proxy: the end-user JWT is forwarded to
    // PostgREST/RLS, so no session lookup (or cookie rotation) belongs here.
    pathname === '/rest/v1' || pathname.startsWith('/rest/v1/')
  )
}

function isOwnedAuthEntry(pathname: string): boolean {
  return pathname === '/api/auth/config' || (ownedAuthEnabled() && [
    '/api/auth/identity', '/api/auth/session', '/api/auth/recovery',
  ].includes(pathname))
}

/**
 * SEED-054 — persist `?ref=CODE` from an affiliate link into the referral
 * cookie, on WHICHEVER response the proxy ends up returning.
 *
 * A referral link points at a marketing page, so the visit almost always ends
 * on the landing-page fall-through — but it may also be an authenticated user
 * who gets redirected, and losing the cookie on that branch loses the
 * attribution. Applying it through this helper keeps every return path covered.
 *
 * LAST WRITE WINS: a fresh `?ref=` overwrites an older cookie. The affiliate who
 * sent the most recent click before signup gets the credit — standard
 * last-touch attribution, and simpler to reason about than a first-touch rule
 * that would need the cookie to be immutable for 90 days.
 *
 * Never validates the code against the DB — the proxy runs on every request and
 * must not add a Supabase round-trip. An unknown code simply fails to resolve at
 * signup time (attribution-server.ts), costing nothing.
 */
function applyReferralCookie(
  request: NextRequest,
  response: NextResponse
): NextResponse {
  const code = readReferralParam(request.nextUrl.searchParams)
  if (!code) return response
  response.cookies.set(REFERRAL_COOKIE, serializeReferralCookie(code, new Date()), {
    ...REFERRAL_COOKIE_OPTIONS,
    // Referral links are https in production; keep the cookie writable on plain
    // http localhost so the flow is testable in dev.
    secure: request.nextUrl.protocol === 'https:',
  })
  return response
}

/**
 * Bot defense, before anything else: a banned IP gets 403, a scanner probing a
 * trap path (/.env, /.git/, xmlrpc.php, …) gets 404 plus an escalating ban
 * (1h → 24h → 7d). In-memory only — no network, no database. Health probes are
 * never blocked, so the orchestrator cannot be locked out. BOT_DEFENSE_MODE=
 * log|off dials it down. See lib/security/bot-defense.ts.
 */
export function botDefenseResponse(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl
  if (pathname === '/api/health' || pathname.startsWith('/api/health/')) return null
  const ip = clientIpFromHeaders(request.headers)
  const remaining = banRemainingMs(ip)
  if (remaining > 0) {
    return new NextResponse('Forbidden', {
      status: 403,
      headers: { 'Cache-Control': 'no-store', 'Retry-After': String(Math.ceil(remaining / 1000)) },
    })
  }
  if (checkTrap(pathname, ip, request.headers.get('user-agent')).trapped) {
    return new NextResponse('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  return null
}

async function proxyInner(request: NextRequest) {
  const blocked = botDefenseResponse(request)
  if (blocked) return blocked
  const { pathname, search } = request.nextUrl
  const canonicalTarget = getCanonicalHostRedirect(
    getRequestOrigin(request),
    pathname,
    search,
    getCanonicalBaseUrl()
  )
  if (canonicalTarget) {
    return NextResponse.redirect(canonicalTarget, 308)
  }
  const demoEntry = classifyDemoEntryRequest(request)

  // The apex handoff must not construct an Auth client or touch apex cookies.
  if (demoEntry.kind === 'apex') {
    return NextResponse.redirect(demoEntry.destination, 303)
  }
  // The route owns exact demo-host session creation/repair. A malformed entry
  // reaches the route's terminal 503 without the proxy refreshing any cookies.
  if (pathname === '/demo/entry') {
    return NextResponse.next({ request })
  }

  // Perf: short-circuit claim-free machine/public API routes BEFORE constructing
  // the Supabase client + calling getClaims(). These endpoints authenticate
  // themselves (signatures/bearer tokens) or are public probes, so the auth
  // validation was pure overhead on every webhook/inngest/cron/health hit. The
  // landing page '/' and all protected routes deliberately fall through below so
  // the session-cookie refresh (getClaims) and protected-route gating still run.
  if (isClaimFreeApiRoute(request.nextUrl.pathname)) {
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = ownedAuthEnabled() ? null : createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // CRITICAL: Use getClaims(), NOT getSession()
  // getSession() does not re-validate the JWT signature against Supabase servers
  let claims = null
  try {
    if (ownedAuthEnabled()) claims = await ownedRequestClaims(request, supabaseResponse)
    else {
      const { data } = await supabase!.auth.getClaims()
      claims = data?.claims ?? null
    }
  } catch {
    claims = null
  }

  // Quick-260718-w4r: authenticated GET / used to 307 to /dashboard here. It now
  // falls through to the landing page — the marketing site must stay reachable
  // when logged in (the landing TopNav resolves the session client-side and
  // shows the avatar + Dashboard link). Sign-in and the OAuth callback redirect
  // to /dashboard explicitly on their own, so nothing relied on this hop.

  // Protect private routes
  // Cron routes authenticate with their own CRON_SECRET Bearer token. They
  // must reach the route handler even when there is no Supabase user session.
  if (!claims && isProtectedRoute(pathname) && !isPublicRoute(pathname)) {
    const demoOrigin = getDemoAppOrigin()
    const requestOrigin = getRequestOrigin(request)
    const url = requestOrigin === demoOrigin?.origin
      ? new URL('/demo/entry', demoOrigin)
      : request.nextUrl.clone()
    if (requestOrigin !== demoOrigin?.origin) {
      url.pathname = '/'
      url.search = ''
      url.searchParams.set('auth', 'login')
    }
    const redirectResponse = NextResponse.redirect(url)
    supabaseResponse.headers.forEach((value, key) => {
      if (key === 'set-cookie') redirectResponse.headers.append(key, value)
    })
    return applyReferralCookie(request, redirectResponse)
  }

  // Allow public routes and authenticated access to protected routes
  return applyReferralCookie(request, supabaseResponse)
}

/**
 * Android TWA purchase-free mode: when the request carries a TWA launch signal
 * (Referer android-app://com.xtimator.app, or ?source=twa) set the sticky
 * first-party `xt_twa=1` cookie on the response, and on the forwarded request so
 * the very first server render already sees it. Never cleared on absence.
 */
export async function proxy(request: NextRequest) {
  const isSignal = hasTwaLaunchSignal({
    referer: request.headers.get('referer'),
    searchParams: request.nextUrl.searchParams,
  })
  if (isSignal) request.cookies.set(TWA_COOKIE_NAME, TWA_COOKIE_VALUE)
  const response = await proxyInner(request)
  if (isSignal) {
    response.cookies.set(TWA_COOKIE_NAME, TWA_COOKIE_VALUE, {
      path: '/',
      sameSite: 'lax',
      secure: true,
      httpOnly: false,
      maxAge: TWA_COOKIE_MAX_AGE,
    })
  }
  return response
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder
     * - webhook endpoints that need raw body
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
