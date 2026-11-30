import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";

const deploymentId = process.env.DEPLOYMENT_VERSION
  ?.trim()
  .replace(/[^a-zA-Z0-9_-]/g, '-');

// SEED-059: the browser calls the Data API at ${NEXT_PUBLIC_SUPABASE_URL}/rest/v1.
// While that is a *.supabase.co host the static entry below already covers it;
// after the cutover to a self-hosted PostgREST (e.g. https://data.xtimator.com)
// its origin must be allowed explicitly. Empty string while on Supabase.
const dataApiConnectSrc = (() => {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '');
    if (url.protocol !== 'https:') return '';
    return /(^|\.)supabase\.(co|in)$/.test(url.hostname) ? '' : ` ${url.origin}`;
  } catch {
    return '';
  }
})();

// Content-Security-Policy (Security Review S10). Shipped in REPORT-ONLY mode:
// it surfaces violations in the browser console / report stream WITHOUT blocking
// anything, so the policy can be validated against the real app (Supabase,
// Stripe, Cloudflare Turnstile) before being switched to enforcing.
// 'unsafe-inline' on script-src is currently required by Next.js + Stripe embeds;
// tighten to a nonce-based variant before flipping to enforce.
const cspReportOnly = [
  "default-src 'self'",
  // browser.sentry-cdn.com — Session Replay lazy-loads replay.min.js from the
  // Sentry CDN (instrumentation-client.ts). Was missing → CSP report on every
  // page that boots Replay (XTIMATOR-E); would hard-break Replay once CSP flips
  // from report-only to enforcing. Event ingestion itself is same-origin via
  // the /monitoring tunnelRoute, so connect-src 'self' already covers it.
  "script-src 'self' 'unsafe-inline' https://js.stripe.com https://challenges.cloudflare.com https://browser.sentry-cdn.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://apis.google.com https://www.youtube.com https://www.googletagmanager.com https://www.google-analytics.com https://connect.facebook.net https://www.clarity.ms https://*.clarity.ms",
  "style-src 'self' 'unsafe-inline'",
  // *.googleusercontent.com — Google account avatars (lh3/lh4/lh5.googleusercontent.com)
  // surfaced after Google OAuth sign-in. Was missing → 35+ CSP img-src reports (XTIMATOR-B).
  //
  // ── Phase 190 (URL-04) CSP audit — conclusion: NOTHING was broadened. ──
  // Pinned by tests/unit/security/csp-same-origin-assets.test.ts. Read that test
  // before editing either of the two lines below.
  //
  // 1. `'self'` is what permits `/storage/{bucket}/{key}` — the Phase 187 asset
  //    proxy route (app/storage/[bucket]/[...key]/route.ts) is same-origin, so
  //    Phase 190 requires NO new source. A `https://xtimator.com` entry was
  //    deliberately NOT added: it would be strictly broader than `'self'` and
  //    URL-04 forbids leaving the policy broader than it needs to be.
  // 2. `https://*.supabase.co` / `*.supabase.in` MUST REMAIN in `img-src`. Rows
  //    written before Phase 190 still hold absolute Supabase URLs and must keep
  //    rendering (Phase 190 Success Criterion 3), and tenant photos on share
  //    pages and in the app still resolve through Supabase SIGNED URLs.
  //    Narrowing is Phase 192's job, AFTER URL-02 rewrites the existing rows.
  // 3. `https://*.supabase.co` MUST REMAIN in `media-src` for a SECOND, much
  //    longer-lived reason: the landing hero background video is deliberately
  //    NOT moved to the proxy (Phase 190 Plan 02, exemption B1 — the proxy is
  //    whole-object pass-through with no Range/206 and no `Accept-Ranges`, and
  //    Safari, desktop and iOS, refuses to play a `<video>` from such an origin).
  //    Video is therefore the one asset class that stays on Supabase egress.
  //    Phase 192 must NOT drop this entry; the prerequisite for ever doing so is
  //    Range/206 support on the asset proxy. Note also that `media-src 'self'`
  //    is NOT a claim that a proxied video would play — CSP permission is not
  //    playback capability.
  // 4. `*.googleusercontent.com` is unrelated to storage (Google OAuth avatars)
  //    and is out of scope for this phase in either direction.
  "img-src 'self' data: blob: https://*.supabase.co https://*.supabase.in https://*.googleusercontent.com https://www.google-analytics.com https://www.googletagmanager.com https://www.facebook.com https://*.clarity.ms",
  "font-src 'self'",
  `connect-src 'self' https://*.supabase.co wss://*.supabase.co${dataApiConnectSrc} https://api.anthropic.com https://api.openai.com https://openrouter.ai https://api.stripe.com https://api.inngest.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.google.com/recaptcha/ https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.facebook.com https://*.clarity.ms`,
  "frame-src https://js.stripe.com https://challenges.cloudflare.com https://www.google.com/recaptcha/ https://*.firebaseapp.com https://www.youtube-nocookie.com",
  "media-src 'self' blob: https://*.supabase.co",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // Pre-launch audit fix: report-only mode was collecting violations
  // NOWHERE — there was no report-uri, so the policy could never actually be
  // validated before flipping to enforcing. Collector: app/api/csp-report.
  "report-uri /api/csp-report",
].join('; ');

// Baseline security headers (Security Review S10 / B03 — "zero headers" finding).
const securityHeaders = [
  // Force HTTPS for two years incl. subdomains. Prod is HTTPS-only (Coolify/Traefik terminates TLS).
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  // Block MIME-type sniffing.
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Clickjacking defense — app is not embedded cross-origin.
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  // Don't leak full URLs to third parties.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Permissions-Policy: allow the capture features Xtimator's core flow needs
  // (microphone for audio, camera for photos, geolocation for job sites) only
  // for same-origin, and disable powerful APIs the app never uses.
  {
    key: 'Permissions-Policy',
    value:
      'camera=(self), microphone=(self), geolocation=(self), payment=(self), accelerometer=(), gyroscope=(), magnetometer=(), usb=(), serial=(), bluetooth=()',
  },
  // CSP in report-only mode — see cspReportOnly note above.
  { key: 'Content-Security-Policy-Report-Only', value: cspReportOnly },
];

const nextConfig: NextConfig = {
  devIndicators: false,
  // Admin Server Actions accept credentials. Next's development invocation
  // logger includes their arguments, so keep that logger disabled.
  logging: { serverFunctions: false },
  output: 'standalone',
  // The native Sharp addon loads these companion libraries outside Node's
  // module resolution. Include the libraries from the installed platform.
  outputFileTracingIncludes: {
    '/*': [
      './node_modules/@img/sharp-win32-*/lib/*.dll',
      './node_modules/@img/sharp-libvips-linux*/lib/*.so*',
      './node_modules/@img/sharp-libvips-darwin-*/lib/*.dylib',
    ],
  },
  // Use the same production-source type boundary as the blocking CI check.
  // Test fixtures are checked separately by the existing advisory bare tsc step.
  typescript: { tsconfigPath: 'tsconfig.ci.json' },
  transpilePackages: ['nucleo-flags'],
  // Self-hosted skew protection: navigation from a browser running an older
  // build hard-reloads instead of sending stale RSC / Server Action references
  // to the newly deployed container.
  deploymentId: deploymentId || undefined,
  experimental: {
    serverActions: {
      // 3 step images (4MB each) + hero image (4MB) + JSON content
      bodySizeLimit: '20mb',
    },
    // Tree-shake barrel imports for large icon / util packages so only the
    // referenced members are bundled.
    optimizePackageImports: ['lucide-react', 'date-fns'],
  },
  images: {
    // Prefer modern formats; AVIF then WebP fall back to the original.
    formats: ['image/avif', 'image/webp'],
    // Supabase public storage cover URLs are effectively immutable — cache the
    // optimized variants for 31 days to avoid re-optimizing on every request.
    minimumCacheTTL: 2678400,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  },
  async redirects() {
    return [
      // Resolve legacy aliases before rendering the authenticated shell.
      { source: '/settings', destination: '/settings/company', permanent: false },
      { source: '/settings/general', destination: '/settings/account', permanent: false },
      { source: '/settings/staff', destination: '/settings/team', permanent: false },
      { source: '/settings/delivery', destination: '/settings/estimates', permanent: false },
      // Next forwards the Stripe return query to the canonical page.
      { source: '/settings/integrations/stripe', destination: '/settings/client-actions', permanent: false },
      { source: '/chat', destination: '/dashboard', permanent: false },
      // Open the project dialog before React renders the authenticated shell.
      { source: '/projects/new', destination: '/projects?modal=new-project', permanent: false },
      // Trash was removed (deletes are permanent); old links land on Projects.
      { source: '/trash', destination: '/projects', permanent: false },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  sourcemaps: {
    deleteSourcemapsAfterUpload: true,
  },
  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
  },
  // Proxy errors through /monitoring to bypass ad-blockers
  tunnelRoute: "/monitoring",
});
