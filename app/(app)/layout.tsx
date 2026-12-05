import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { getCachedBranding } from '@/lib/platform-config'
import { getAuthClaims } from '@/lib/queries/auth'
import { getActiveCompany, getMembershipCompanies } from '@/lib/queries/active-company'
import { requireServiceClient } from '@/lib/supabase/service'
import { createClient } from '@/lib/supabase/server'
import { computeUsagePercent } from '@/lib/billing/usage-percent'
import { getLiveGrantedCredits } from '@/lib/queries/credits'
import { getSupportModeSession } from '@/lib/auth/support-mode'
import { SupportModeBanner } from '@/components/admin/support-mode-banner'
import { Sidebar } from '@/components/app-shell/sidebar'
import { Topbar } from '@/components/app-shell/topbar'
import { BottomNav } from '@/components/app-shell/bottom-nav'
import { MobileHeader } from '@/components/app-shell/mobile-header'
import { PaywallBanner } from '@/components/billing/paywall-banner'
import { BillingStateProvider } from '@/components/billing/billing-state-context'
import { getPaywallContext } from '@/lib/billing/access-guard'
import { canUseManualEstimates } from '@/lib/billing/plan-features'
import { getSaasSalesAvailability } from '@/lib/billing/saas-sales'
import { DemoBanner } from '@/components/demo/demo-banner'
import { isDemoCompany } from '@/lib/demo/config'
import { academyEntryPointVisible } from '@/lib/academy/access'
import { UpgradeModal } from '@/components/billing/upgrade-modal'
import { BuyCreditsProvider } from '@/components/billing/buy-credits'
import { BillingStatusToast } from '@/components/billing/billing-status-toast'
import { PausedEstimateSheet } from '@/components/billing/paused-estimate-sheet'
import { TourProvider } from '@/components/tour/tour-provider'
import { WelcomeModal } from '@/components/tour/welcome-modal'
import { TourSpotlight } from '@/components/tour/tour-spotlight'
import { TourHelpButton } from '@/components/tour/tour-help-button'
import { TwaProvider } from '@/components/pwa/twa-provider'
import { isTwaRequest } from '@/lib/pwa/twa-context'
import { SWRegister } from '@/components/pwa/sw-register'
import { SessionKeepalive } from '@/components/pwa/session-keepalive'
import { OwnerDeviceMarker } from '@/components/workspace/owner-device-marker'
import { InstallPrompt } from '@/components/pwa/install-prompt'
import { OfflineIndicator } from '@/components/pwa/offline-indicator'
import { UpdateAvailableBanner } from '@/components/pwa/update-available-banner'
import { NewProjectDialog } from '@/components/projects/new-project-dialog'
import { EstimateCreationPopup } from '@/components/projects/estimate-creation-popup'
import { BackgroundGenerationWatcher } from '@/components/capture/background-generation-watcher'
import { ChatBubble } from '@/components/chat/chat-bubble'
import { BreadcrumbProvider } from '@/components/app-shell/breadcrumb-context'
import type { Metadata } from 'next'
import { PRIVATE_ROBOTS } from '@/lib/seo/route-policy'

export const metadata: Metadata = { robots: PRIVATE_ROBOTS }

export default async function AppShellLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const claims = await getAuthClaims()
  // Android TWA (Google Play): purchase-free mode (no prices / buy CTAs).
  const isTwa = await isTwaRequest()

  if (!claims) {
    redirect('/?auth=login')
  }

  // Start branding immediately — no dependency on company (D-06, D-09)
  const brandingPromise = getCachedBranding()

  // Phase 151 (SUPPORT-02/04): a super admin with a valid, signed Support Mode
  // session bypasses the tenant's own active-company/RLS resolution entirely —
  // resolved via requireServiceClient() directly, never via the tenant's own
  // active-company resolver.
  // Checked BEFORE the normal flow so an admin impersonating company X never
  // also resolves/renders their own membership's company.
  const supportSession = await getSupportModeSession()
  if (supportSession) {
    const svc = requireServiceClient()
    const { data: supportCompany } = await svc
      .from('companies')
      .select('id, name, logo_url, owner_name, theme_preference, industry, currency_code, tier, credit_balance')
      .eq('id', supportSession.companyId)
      .single()

    if (supportCompany) {
      // adminRow existence is already re-verified inside getSupportModeSession()
      // itself (never trust the cookie's claim alone) — this read is only to
      // obtain the admin's display email for the banner, not a security check.
      const [{ data: adminAuthUser }, branding, supportGrantedThisCycle] = await Promise.all([
        svc.auth.admin.getUserById(supportSession.adminUserId),
        brandingPromise,
        getLiveGrantedCredits(supportSession.companyId),
      ])
      const adminEmail = adminAuthUser.user?.email ?? ''
      const navUser = { email: adminEmail, avatarUrl: null }

      // Phase 152 (CREDITUI-03) integration fix: compute the IMPERSONATED
      // tenant's real usage, mirroring the normal-flow calculation below —
      // a hardcoded 0 here would show every tenant as "0% used" while an
      // admin is in Support Mode, which is misleading (not a security issue,
      // but an accuracy gap the milestone's integration check flagged).
      //
      // CREDITFIX-01: the denominator is now what was ACTUALLY granted this
      // UTC cycle (credit_ledger 'grant'/'topup' rows), not the static
      // configured monthlyCreditGrant — a company that never received its
      // full grant this cycle no longer renders a false high percentage, and
      // a mid-cycle top-up no longer clamps to a permanent 0%. The denominator
      // sums every live lot (signup/adjust included), so it is 0 only when the
      // company has no live lot; then percentUsed is null and the chip falls
      // back to the balance.
      const supportBalance = supportCompany.credit_balance ?? 0
      const supportPercentUsed =
        supportGrantedThisCycle === 0
          ? null
          : computeUsagePercent({
              balance: supportBalance,
              cycleGrant: Math.max(supportGrantedThisCycle, supportBalance),
            })

      return (
        <TwaProvider isTwa={isTwa}>
        <TourProvider>
          <BreadcrumbProvider>
            <div className="flex h-[100dvh] overflow-hidden">
              <Sidebar
                branding={{ appName: branding.appName, logoUrl: branding.logoUrl }}
                company={supportCompany}
                memberships={[]}
                isDemo={false}
                isAdmin={true}
                user={{ email: adminEmail, name: supportCompany.owner_name ?? null }}
              />
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <Topbar
                  company={supportCompany}
                  userId={supportSession.adminUserId}
                  isAdmin={true}
                  credits={{ percentUsed: supportPercentUsed, balance: supportBalance }}
                />
                <MobileHeader
                  branding={{ appName: branding.appName, logoUrl: branding.logoUrl }}
                  navUser={navUser}
                  isDemo={false}
                  memberships={[]}
                  activeCompanyId={supportCompany.id}
                  isAdmin={true}
                  userName={supportCompany.owner_name ?? null}
                  credits={{ percentUsed: supportPercentUsed, balance: supportBalance }}
                />
                <SupportModeBanner companyName={supportCompany.name} adminEmail={adminEmail} />
                <main data-shell="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-y-auto pb-[calc(5rem_+_env(safe-area-inset-bottom,_0px))] md:pb-6">
                  {children}
                </main>
              </div>
              <BottomNav isDemo={false} />
              <NewProjectDialog />
              <EstimateCreationPopup />
              <BackgroundGenerationWatcher />
              <UpgradeModal />
              <WelcomeModal />
              <TourSpotlight />
              <OfflineIndicator />
              <UpdateAvailableBanner />
              <InstallPrompt />
              <SWRegister />
              <SessionKeepalive />
            </div>
          </BreadcrumbProvider>
        </TourProvider>
        </TwaProvider>
      )
    }
    // supportCompany resolution failed (e.g. company deleted mid-session) —
    // fall through to normal flow below, matching CONTEXT.md's "if company
    // resolution fails, fall through to normal flow" guidance.
  }

  // Phase 79 (D-10, D-11): primary company read now flows through the active-company
  // helpers instead of the legacy user-keyed cache. The 1:1 backfill from Phase 79 Plan 01
  // means existing users get the same single company resolved via fallback, so this is a
  // no-op behavioral change for current users.
  // getActiveCompany() already resolves the active company id internally (and
  // sets the cookie on fallback), so we derive activeCompanyId from it instead
  // of calling getActiveCompanyId() a second time — that helper runs a
  // company_members query, and calling it twice doubled that cost on every
  // authed page load.
  const company = await getActiveCompany()
  if (!company) {
    redirect('/onboarding')
  }
  const activeCompanyId = company.id

  // Read-only public demo: the active company is the dedicated demo company.
  const isDemo = isDemoCompany(activeCompanyId)

  const supabase = await createClient()
  const [branding, adminRow, billingRow, memberships, { data: userData }, grantedThisCycle, paywall, academyAvailable, sales, manualEstimates] =
    await Promise.all([
      brandingPromise, // already in flight
      requireServiceClient()
        .from('platform_admins')
        .select('user_id')
        .eq('user_id', claims.sub)
        .maybeSingle(),
      // Phase 79 (D-10): billing row keyed by activeCompanyId. Replaces the prior
      // user-keyed lookup which presumed a 1:1 user→company relationship.
      requireServiceClient()
        .from('companies')
        .select('tier, credit_balance')
        .eq('id', activeCompanyId)
        .single(),
      // Phase 81 (SWITCH-13): membership list for the company switcher dropdown.
      // Parallel fetch — no dependency on the prior awaits beyond auth (claims).
      getMembershipCompanies(),
      supabase.auth.getUser(),
      // Phase 152 (CREDITUI-03) / CREDITFIX-01: actual credit_ledger
      // 'grant'/'topup' sum for the current UTC cycle — the topbar usage
      // chip's percentUsed denominator. Replaces the static configured
      // monthlyCreditGrant, which lied whenever the ledger and the config
      // disagreed (a company that never received its full grant this cycle,
      // or one that topped up mid-cycle).
      getLiveGrantedCredits(activeCompanyId),
      // SEED-055 Phase D: credits-are-the-only-wall state. Inert (active) while
      // enforcement is OFF; fails open on a read error.
      getPaywallContext(activeCompanyId),
      // Academy entry point: true only when a published course is visible for this
      // app (cached ~5 min, never throws, always false for the demo).
      academyEntryPointVisible(isDemo),
      isTwa || isDemo ? null : getSaasSalesAvailability(activeCompanyId),
      isDemo ? false : canUseManualEstimates(activeCompanyId).catch(() => false),
    ])
  const isAdmin = !!adminRow.data

  const balance = billingRow.data?.credit_balance ?? 0
  // Only with no live credit lot at all is there no valid denominator —
  // percentUsed is null and the chip falls back to showing the balance.
  const percentUsed =
    grantedThisCycle === 0
      ? null
      : computeUsagePercent({ balance, cycleGrant: Math.max(grantedThisCycle, balance) })

  const navUser = {
    email: userData.user?.email ?? '',
    avatarUrl: (userData.user?.user_metadata?.avatar_url as string | undefined) ?? null,
  }

  return (
    <TwaProvider isTwa={isTwa}>
    <TourProvider>
      <BreadcrumbProvider>
        <div className="flex h-[100dvh] overflow-hidden">
          <Sidebar
            branding={{
              appName: branding.appName,
              logoUrl: branding.logoUrl,
            }}
            company={company}
            memberships={memberships}
            isDemo={isDemo}
            isAdmin={isAdmin}
            user={{ email: navUser.email, name: company.owner_name ?? null }}
            academyAvailable={academyAvailable}
          />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <Topbar
              company={company}
              userId={claims.sub as string}
              isAdmin={isAdmin}
              credits={{ percentUsed, balance }}
            />
            <MobileHeader
              branding={{ appName: branding.appName, logoUrl: branding.logoUrl }}
              navUser={navUser}
              isDemo={isDemo}
              memberships={memberships}
              activeCompanyId={activeCompanyId}
              isAdmin={isAdmin}
              userName={company.owner_name ?? null}
              academyAvailable={academyAvailable}
              credits={{ percentUsed, balance }}
            />
            {isDemo && <DemoBanner />}
            {paywall.state !== 'active' && (
              <PaywallBanner
                state={paywall.state}
                canPurchase={sales?.canPurchase}
                priceLabel={isTwa ? '' : paywall.priceLabel}
                logoUrl={branding.logoUrl}
                appName={branding.appName}
              />
            )}
            <main data-shell="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-y-auto pb-[calc(5rem_+_env(safe-area-inset-bottom,_0px))] md:pb-6">
              <BillingStateProvider state={paywall.state} manualEstimates={manualEstimates}>{children}</BillingStateProvider>
            </main>
          </div>
          <BottomNav isDemo={isDemo} />
          {/* The in-app chat bubble — hidden in the read-only demo (write tools
              refuse mutations there anyway) and in Support Mode (admin tooling,
              rendered by the other branch above). */}
          {/* SEED-055: chat is on every plan (credits meter it), so `chatEnabled` is
              always true. The prop goes away together with chat-upgrade-prompt.tsx
              once chat-bubble.tsx is free to edit. */}
          {!isDemo && <ChatBubble chatEnabled={true} logoUrl={branding.logoUrl} />}
          <NewProjectDialog manualEstimates={manualEstimates} />
          <EstimateCreationPopup />
          <BackgroundGenerationWatcher />
          <UpgradeModal canPurchase={sales?.canPurchase} />
          {/* Credits plan 2026-11-20: one buy dialog for every "Buy credits",
              and the Stripe return toast on whichever page Checkout comes back to. */}
          {!isDemo && <BuyCreditsProvider />}
          <Suspense fallback={null}>
            <BillingStatusToast />
            {/* Credits plan 2026-11-20: ?paused=<attempt> on a project opens it. */}
            {!isDemo && <PausedEstimateSheet />}
          </Suspense>
          <WelcomeModal />
          <TourSpotlight />
          <OfflineIndicator />
          <UpdateAvailableBanner />
          <InstallPrompt />
          <SWRegister />
          <SessionKeepalive />
          <OwnerDeviceMarker />
        </div>
      </BreadcrumbProvider>
    </TourProvider>
    </TwaProvider>
  )
}
