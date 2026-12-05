'use server'

import { isAddonAvailable, ADD_COMPANY_UNAVAILABLE_ERROR } from '@/lib/billing/addon-availability'
import { createClient } from '@/lib/supabase/server'
import { requireServiceClient } from '@/lib/supabase/service'
import { serverStorage } from '@/lib/storage/server'
import { isOwnLogoProxyPath, storageProxyPath } from '@/lib/storage/asset-url'
import { convertImageToWebp } from '@/lib/image/webp'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { redirect } from 'next/navigation'
import { revalidatePath, updateTag } from 'next/cache'
import { cookies } from 'next/headers'
import { DEFAULT_CURRENCY_CODE, normalizeCurrencyCode } from '@/lib/money/currency'
import {
  ACTIVE_COMPANY_COOKIE,
  ACTIVE_COMPANY_COOKIE_OPTIONS,
  getActiveCompanyId,
} from '@/lib/queries/active-company'
import { sendWelcomeEmail } from '@/lib/email/account-emails'
import { dispatchXphereSync } from '@/lib/integrations/xphere/dispatch'
import { seedIndustryPriceBook } from '@/lib/price-book-seed'
import { getDefaultTaxRate } from '@/lib/tax-rates'
import { resolveIndustries } from '@/lib/industries'
import { captureBackgroundError } from '@/lib/observability/capture'
import { grantSignupCredits } from '@/lib/billing/credit-ledger'
import { getBillingConfig } from '@/lib/billing/billing-config'
import { notifyOps } from '@/lib/observability/ops-alert'
import { ensureWhatsAppSenderForUser } from '@/lib/whatsapp/sender-link'
import { sendWelcomeTemplate } from '@/lib/whatsapp/welcome-template'
import { WHATSAPP_WELCOME_COOKIE } from '@/lib/whatsapp/welcome-card'
import { assertWritable } from '@/lib/demo/guard'
import { attributeReferralFromCookie } from '@/lib/affiliates/attribution-server'
import { recordSignupAcquisition } from '@/lib/marketing/acquisition-server'

interface CompanyFormData {
  companyName?: string
  subdomain?: string
  ownerName?: string
  phone?: string
  email?: string
  website?: string
  industries?: string[]
  customIndustries?: string[]
  prefillPriceBook?: boolean
  brandPrimaryColor?: string
  address?: string
  city?: string
  state?: string
  zip?: string
  licenseNumber?: string
  insuranceInfo?: string
  defaultTaxRate?: number
  defaultPaymentTerms?: string
  defaultWarrantyTerms?: string
  defaultValidityDays?: number
  logoUrl?: string
  language?: string
  currencyCode?: string
}

export interface CreateOrUpdateCompanyOptions {
  /**
   * Phase 79 — D-12 / D-13:
   *  - 'first' (default) — Phase 2 onboarding flow. SELECT-then-INSERT/UPDATE, now
   *      SELECT via `.order(created_at ASC).limit(1).maybeSingle()` (was `.single()`,
   *      which returned an ERROR — silently discarded — for any user owning 2+
   *      companies, misrouting them into the INSERT branch on every re-submit and
   *      re-minting the one-time signup credit grant indefinitely). A lookup query
   *      error now always short-circuits with an explicit `{ error }` return, never
   *      treated as "no company". The INSERT branch additionally gates the signup
   *      credit grant on a count of the user's prior `company_members` rows
   *      (counted with the service client BEFORE the insert, so it never includes
   *      the row just created) — belt-and-suspenders for the case where the
   *      `companies.user_id` lookup itself misses an existing company (e.g. one
   *      the user was invited into rather than created).
   *  - 'add' — Phase 80 add-company flow. Always INSERT (no UPDATE). After insert:
   *      1. Write a company_members row (user_id, new_company_id, 'owner').
   *      2. Set the `active_company_id` cookie to the new company's id.
   *      3. Inherit `tier` and `tier_trial_ends_at` from the user's PREVIOUS active company
   *         (D-14, D-15) — no fresh trial for trial-farmers.
   */
  mode?: 'first' | 'add'
}

const MAX_ONBOARDING_LOGO_SIZE = 2 * 1024 * 1024
const ACCEPTED_ONBOARDING_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp']

/**
 * Server-side logo upload for the onboarding survey — replaces the previous
 * client-side direct-to-storage upload (sharp only runs server-side, so
 * WebP conversion requires this round-trip).
 *
 * Returns a SAME-ORIGIN `/storage/logos/...` path (Phase 190, URL-01) — a URL
 * this app serves itself via the Phase 187 asset proxy. Do not confuse that
 * with the original bug this function was written to fix: the old client-side
 * code persisted the bare storage KEY (`{userId}/logo.webp`, no `/storage/`
 * prefix), which no browser could resolve. A relative value is only correct
 * when it is a path the app actually routes.
 */
export async function uploadOnboardingLogoAction(formData: FormData) {
  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData?.user) return { error: 'Not authenticated' }

  const denied = await assertWritable()
  if (denied) return denied

  const file = formData.get('file')
  if (!(file instanceof File) || file.size === 0) return { error: 'No file provided.' }
  if (!ACCEPTED_ONBOARDING_LOGO_TYPES.includes(file.type)) return { error: 'Unsupported image format. Please upload a PNG, JPG, or WebP file.' }
  if (file.size > MAX_ONBOARDING_LOGO_SIZE) return { error: 'Logo must be under 2MB.' }

  // Phase 188 (PROV-01): serverStorage() honors the server-wide provider
  // selection. In Supabase mode this is byte-identical to the prior Supabase-only factory call
  // — same user-scoped client, same storage.objects RLS. In R2 mode the client
  // is ignored and that RLS layer does not exist, so the supabase.auth.getUser()
  // check + assertWritable() above are the sole authorization gate for this
  // object.
  const storage = serverStorage(supabase)
  const path = `${userData.user.id}/logo.webp`
  try {
    const webpBuffer = await convertImageToWebp(file)
    await storage.upload('logos', path, webpBuffer, { contentType: 'image/webp', upsert: true })
    return { data: { url: storageProxyPath('logos', path) } }
  } catch (err) {
    console.error('[uploadOnboardingLogoAction] upload error:', err)
    return { error: 'Logo upload failed.' }
  }
}

/**
 * SEED-055 Phase D: the signup grant is awaited (a lost grant used to strand a
 * new account on a zero balance and straight into the paywall). One retry on
 * `applied:false` (the RPC is idempotent on `signup:{companyId}`, so a replay is
 * harmless), then an ops alert on final failure. NEVER throws and never blocks
 * onboarding; getAccessState also self-heals a grant that is still missing.
 * Not exported: a 'use server' module would expose it as a public action.
 */
async function grantSignupCreditsWithRetry(companyId: string): Promise<void> {
  const alert = (message: string) =>
    void notifyOps({
      kind: 'signup_credit_grant_failed',
      severity: 'error',
      title: 'Signup credit grant failed',
      message,
      dedupeKey: `signup_credit_grant_failed:${companyId}`,
    })
  try {
    let result = await grantSignupCredits(companyId)
    if (!result?.applied) result = await grantSignupCredits(companyId)
    if (result?.applied) return
    // A grant size of 0 is "nothing to grant", not a failure.
    const cfg = await getBillingConfig()
    if (!(cfg.signupCreditGrant > 0)) return
    alert(
      `Company ${companyId} did not receive its signup credits after a retry. The access-state self-heal retries on first load; check credit_ledger_write_failed alerts.`,
    )
  } catch (err) {
    captureBackgroundError('company.signupCreditGrant')(err)
    alert(
      `Company ${companyId} signup grant threw: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export async function createOrUpdateCompany(
  data: CompanyFormData,
  options?: CreateOrUpdateCompanyOptions
) {
  const mode = options?.mode ?? 'first'

  // SEED-055 D9: one company + one user per account until add-ons exist.
  // Refuse before ANY read or write. The super-admin handoff
  // (lib/actions/admin-handoff.ts) creates companies through its own path and
  // is unaffected. Existing extra companies / memberships stay as they are.
  if (mode === 'add' && !isAddonAvailable('extraCompanies')) {
    return { error: ADD_COMPANY_UNAVAILABLE_ERROR, code: 'addon_unavailable' as const }
  }
  const supabase = await createClient()

  // T-79-03-01: re-verify auth.uid() at the top. user_id in INSERTs is sourced
  // from claims.sub — never from a parameter.
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' }

  const denied = await assertWritable()
  if (denied) return denied

  // Resolve services: replace the 'other' sentinel with the custom text and
  // dedupe. `industry` (singular) keeps the primary (= industries[0]) for
  // backward-compat readers: tax-rate defaults + the AI prompt builder.
  const resolvedIndustries = resolveIndustries([
    ...(data.industries ?? []),
    ...(data.customIndustries ?? []),
  ])
  const primaryIndustry = resolvedIndustries[0] ?? null

  // Smart-fill the default tax rate from state + service type when the caller
  // didn't supply one (onboarding no longer asks for tax). Editable later in
  // Settings → Defaults.
  const autoTaxRate = getDefaultTaxRate(primaryIndustry, data.state)

  // The logo URL comes from the browser and is later fetched server-side by the
  // PDF renderer (SSRF). Accept only empty or a proxy path under the caller's own
  // user prefix (what the onboarding uploaders write); anything else is dropped.
  const submittedLogoUrl = data.logoUrl || null
  const logoUrlTrusted =
    submittedLogoUrl === null || isOwnLogoProxyPath(submittedLogoUrl, [claims.sub as string])

  // Build the row object mapping form fields to DB columns
  const row = {
    user_id: claims.sub,
    name: data.companyName || 'My Company',
    subdomain: data.subdomain ? data.subdomain.toLowerCase() : null,
    owner_name: data.ownerName || null,
    phone: data.phone || null,
    email: data.email || null,
    website: data.website || null,
    industry: primaryIndustry,
    industries: resolvedIndustries,
    brand_primary_color: data.brandPrimaryColor || SYSTEM_COLORS.primary,
    logo_url: logoUrlTrusted ? submittedLogoUrl : null,
    address: data.address || null,
    city: data.city || null,
    state: data.state || null,
    zip: data.zip || null,
    license_number: data.licenseNumber || null,
    insurance_info: data.insuranceInfo || null,
    default_tax_rate: data.defaultTaxRate ?? autoTaxRate ?? 0,
    // SEED-056: blank stays NULL; nothing is seeded on the owner's behalf.
    default_payment_terms: data.defaultPaymentTerms?.trim() || null,
    default_warranty_terms: data.defaultWarrantyTerms?.trim() || null,
    default_validity_days: data.defaultValidityDays ?? 30,
    default_estimate_language: data.language && data.language !== 'en' ? data.language : null,
    // The owner's own onboarding choice, English included (marketing email language).
    owner_language: data.language ?? 'en',
    currency_code: normalizeCurrencyCode(data.currencyCode ?? DEFAULT_CURRENCY_CODE),
  }

  if (mode === 'add') {
    // D-13: 'add' mode is unconditional INSERT. We do NOT SELECT first.
    // D-14: resolve the "source" company for TIER inheritance — an added company
    // by the same user inherits the tier and gets NO fresh signup credit grant
    // (Billing v2 anti credit-farming: fresh free allowances come only from a
    // genuinely new account's first company).
    const sourceCompanyId = await getActiveCompanyId()
    let inheritedTier: string | undefined

    if (sourceCompanyId) {
      const { data: source } = await supabase
        .from('companies')
        .select('tier')
        .eq('id', sourceCompanyId)
        .single()

      if (source) {
        inheritedTier = source.tier as string
      }
    }

    // Build INSERT row. `tier` is deliberately NOT sent: billing/ownership columns
    // are service-role only, and migration 20261121170000 resets any value a
    // client role puts on INSERT to its default. The inherited tier is applied
    // through the service client after the insert (below); without a source
    // company the DB DEFAULT 'free' applies (degenerate path — Phase 80 UI
    // requires a source).
    //
    // Phase 85: companies.user_id stays NOT NULL until v5+ drops the column.
    // INSERT WITH CHECK still requires (user_id = auth.uid()). Set it explicitly to claims.sub.
    const insertRow: Record<string, unknown> = { ...row, user_id: claims.sub }

    const { data: inserted, error: insertErr } = await supabase
      .from('companies')
      .insert(insertRow)
      .select('id')
      .single()

    if (insertErr || !inserted) {
      return {
        error:
          'Could not save your company details. Please check your connection and try again.',
      }
    }

    const newCompanyId = (inserted as { id: string }).id

    // T-79-03-02: RLS on company_members has no INSERT policy (D-03) → use service-role.
    // (user_id, company_id) values are derived from claims.sub (verified above) and the
    // just-inserted company.id (server-controlled), never from caller-supplied parameters.
    const service = requireServiceClient()
    const { error: memberErr } = await service
      .from('company_members')
      .insert({
        user_id: claims.sub,
        company_id: newCompanyId,
        role: 'owner',
      })

    if (memberErr) {
      return {
        error:
          'Could not finalize company membership. Please try again.',
      }
    }

    // D-14: inherit the source company's tier through the service client. The
    // value was read above from a company the caller can already see, so this
    // grants nothing new. A failure must not strand the user: the company and
    // its membership already exist, so log it (Sentry) and carry on; the
    // company then keeps the default 'free' tier, which is the safe direction.
    if (inheritedTier !== undefined) {
      const { error: tierErr } = await service
        .from('companies')
        .update({ tier: inheritedTier })
        .eq('id', newCompanyId)
      if (tierErr) {
        console.error(
          `[createOrUpdateCompany] mode:add could not apply inherited tier "${inheritedTier}" to company ${newCompanyId}: ${tierErr.message}`,
        )
        captureBackgroundError('company.inheritTier')(tierErr)
      }
    }

    // SEED-055 Phase C: an added company gets NO automatic credit lot (owner
    // decision). Phase D blocks adding companies entirely.

    // Seed industry-specific price book defaults — ONLY when the user opted in
    // (fire-and-forget). Unchecked → the price book starts empty.
    if (data.prefillPriceBook) {
      seedIndustryPriceBook(service, newCompanyId, resolvedIndustries, row.currency_code).catch(
        captureBackgroundError('company.seedPriceBook'),
      )
    }

    // Send welcome email to new account owner (fire-and-forget)
    const userEmail = (claims as Record<string, unknown>).email as string | undefined
    sendWelcomeEmail({
      toEmail: userEmail ?? data.email ?? '',
      ownerName: data.ownerName,
      companyName: data.companyName ?? 'My Company',
    }).catch(captureBackgroundError('company.welcomeEmail'))

    // Mirror the new company into Xphere CRM (fire-and-forget).
    dispatchXphereSync(newCompanyId, 'company.created')

    // D-12: set the active_company_id cookie to the new company's id.
    const cookieStore = await cookies()
    cookieStore.set(ACTIVE_COMPANY_COOKIE, newCompanyId, ACTIVE_COMPANY_COOKIE_OPTIONS)

    // Preserve the existing onboarding_complete cookie pattern (used by TourProvider).
    cookieStore.set('onboarding_complete', '1', {
      httpOnly: false,
      maxAge: 60,
      path: '/',
      sameSite: 'lax',
    })

    updateTag('company')
    revalidatePath('/', 'layout')
    redirect('/dashboard')
  }

  // mode === 'first' — Phase 79 D-12 SELECT-then-INSERT/UPDATE pattern (Pitfall 6:
  // no UNIQUE constraint on user_id).
  //
  // D-13/D-14 guard: `.single()` on a user with 2+ companies owned via `user_id`
  // returns PGRST116 (an error), which the old code silently discarded —
  // `existing` came out `null`, so a user who already had companies fell into
  // the INSERT branch and re-earned a fresh signup credit grant on every
  // re-submit. `.order(created_at ASC).limit(1).maybeSingle()` deterministically
  // picks the user's oldest company instead of erroring, and the query error
  // (checked explicitly below) is never treated as "no company".
  const { data: existing, error: lookupError } = await supabase
    .from('companies')
    .select('id')
    .eq('user_id', claims.sub)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    return { error: 'Could not load your company. Please try again.' }
  }

  if (existing) {
    // Update existing company
    // An untrusted logo URL leaves the stored logo untouched instead of wiping it.
    const { logo_url: _logoUrl, ...rowWithoutLogo } = row
    const { error } = await supabase
      .from('companies')
      .update(logoUrlTrusted ? row : rowWithoutLogo)
      .eq('id', existing.id)

    if (error) {
      return {
        error:
          'Could not save your company details. Please check your connection and try again.',
      }
    }

    // Self-healing (pre-launch audit fix B6): a PRIOR onboarding attempt may
    // have created this `companies` row but failed to insert the matching
    // company_members row (that insert's error used to be silently ignored —
    // see the 'else' branch below). getActiveCompany() resolves exclusively
    // via company_members, so that failure mode permanently locked the user
    // in a dashboard<->onboarding redirect loop. Re-submitting onboarding
    // lands in THIS branch (a `companies` row already exists for the user),
    // so repair the missing membership here rather than requiring a manual
    // DB fix.
    const healService = requireServiceClient()
    const { data: existingMember } = await healService
      .from('company_members')
      .select('user_id')
      .eq('user_id', claims.sub)
      .eq('company_id', existing.id)
      .maybeSingle()
    if (!existingMember) {
      const { error: healErr } = await healService.from('company_members').insert({
        user_id: claims.sub,
        company_id: existing.id,
        role: 'owner',
      })
      if (healErr) {
        return {
          error: 'Could not finalize company membership. Please try again.',
        }
      }
    }

    // Mirror the company update into Xphere CRM (fire-and-forget).
    dispatchXphereSync(existing.id, 'company.updated')

    // Link the verified signup phone to WhatsApp (best-effort, never throws; also
    // heals an owner whose first completion attempt failed before this point).
    await ensureWhatsAppSenderForUser(claims.sub as string, existing.id)
  } else {
    // Insert new company.
    // Billing v2: the free tier IS the trial — no 14-day clock. tier uses the DB
    // DEFAULT 'free'; the one-time signup credit grant (below) is the entire
    // free allowance, and the credit gate is the wall once it's spent.
    //
    // D-13/D-14 guard: the `existing` lookup above is scoped to `companies.user_id`,
    // which misses a company this user is a MEMBER of but did not create (e.g.
    // invited into someone else's company). Count prior `company_members` rows
    // for this user BEFORE inserting — the real signal for "is this a genuinely
    // first company" — with the service client (company_members has no
    // user-readable SELECT policy, D-03).
    const service = requireServiceClient()
    const { count: priorMembershipCount, error: memberCountErr } = await service
      .from('company_members')
      .select('user_id', { count: 'exact', head: true })
      .eq('user_id', claims.sub)

    if (memberCountErr) {
      return { error: 'Could not load your company. Please try again.' }
    }

    const { data: newCompany, error } = await supabase
      .from('companies')
      .insert(row)
      .select('id')
      .single()

    if (error || !newCompany) {
      return {
        error:
          'Could not save your company details. Please check your connection and try again.',
      }
    }

    // 'first' mode must also register company_members so RLS on projects/estimates passes.
    const { error: memberErr } = await service.from('company_members').insert({
      user_id: claims.sub,
      company_id: newCompany.id,
      role: 'owner',
    })
    if (memberErr) {
      // Pre-launch audit fix (B6): this insert's error was previously
      // unchecked. A failure here left a `companies` row with NO matching
      // company_members row — and getActiveCompany() resolves EXCLUSIVELY via
      // company_members, so the user would be stuck in a permanent
      // dashboard<->onboarding redirect loop with no self-service recovery
      // (re-submitting hit the `existing` branch below, which didn't retry
      // this insert either — now self-healing, see that branch).
      return {
        error: 'Could not finalize company membership. Please try again.',
      }
    }

    // Phase 175 (PLAT-01) — a brand-new tenant signing up is a platform event.
    // Sibling call — never routes through notify() (that pipe is company-scoped).
    void notifyOps({
      kind: 'tenant_signup',
      title: 'New tenant signup',
      message: '',
      severity: 'warning',
      icon: '🎉',
      fields: [
        ['Company', row.name],
        ['Industries', resolvedIndustries.join(', ') || 'none'],
        ['Owner', row.owner_name],
        ['Phone', row.phone],
        ['Email', row.email],
        ['Location', [row.city, row.state].filter(Boolean).join(', ')],
        ['Language', row.default_estimate_language ?? 'en'],
        ['Company ID', newCompany.id],
      ],
    })

    // Billing v2: one-time signup credit grant — the free tier's allowance.
    // Idempotent (ledger key `signup:{companyId}`); awaited with one retry
    // (SEED-055 Phase D); a failure alerts ops but never breaks onboarding.
    //
    // D-13/D-14 guard: only for a GENUINE first company. `priorMembershipCount`
    // was counted above, BEFORE this insert, so it never includes the row just
    // created — a count > 0 means this user already had at least one company
    // and must not mint another `signup:{companyId}` grant.
    if (priorMembershipCount && priorMembershipCount > 0) {
      console.warn(
        `[createOrUpdateCompany] mode:first skipped signup credit grant for company ${newCompany.id} — user ${claims.sub} already has ${priorMembershipCount} prior company_members row(s)`,
      )
    } else {
      await grantSignupCreditsWithRetry(newCompany.id)
    }

    // SEED-054: credit the affiliate whose link brought this signup, if any.
    // FIRST-company mode ONLY — the 'add' branch above deliberately skips it,
    // exactly like the signup credit grant: a user who already has a tenant must
    // not be able to mint a fresh commission stream by adding companies.
    // Fire-and-forget and itself never-throw; a growth-accounting side effect
    // must never break onboarding.
    attributeReferralFromCookie(newCompany.id).catch(
      captureBackgroundError('company.affiliateAttribution'),
    )

    // Ads tracking: where this signup came from (first-party cookies) and the
    // sign_up conversion, dormant until enabled in /admin/integrations. First
    // company only, same rule as the affiliate attribution above. Never throws.
    if (!priorMembershipCount) {
      recordSignupAcquisition(newCompany.id).catch(captureBackgroundError('company.signupAcquisition'))
    }

    // Seed industry-specific price book defaults — ONLY when the user opted in
    // (fire-and-forget). Unchecked → the price book starts empty.
    if (data.prefillPriceBook) {
      seedIndustryPriceBook(service, newCompany.id, resolvedIndustries, row.currency_code).catch(
        captureBackgroundError('company.seedPriceBook'),
      )
    }

    // Send welcome email (fire-and-forget)
    const userEmail2 = (claims as Record<string, unknown>).email as string | undefined
    sendWelcomeEmail({
      toEmail: userEmail2 ?? data.email ?? '',
      ownerName: data.ownerName,
      companyName: data.companyName ?? 'My Company',
    }).catch(captureBackgroundError('company.welcomeEmail'))

    // Mirror the new company into Xphere CRM (fire-and-forget).
    dispatchXphereSync(newCompany.id, 'company.created')

    const cookieStore2 = await cookies()
    cookieStore2.set(ACTIVE_COMPANY_COOKIE, newCompany.id, ACTIVE_COMPANY_COOKIE_OPTIONS)

    // Phase 3a: the verified signup phone becomes the company's WhatsApp owner
    // sender right away (no admin step). Best-effort; never throws or blocks setup.
    await ensureWhatsAppSenderForUser(claims.sub as string, newCompany.id)

    // Phase 3b: first WhatsApp message = approved welcome template (needs consent +
    // linked sender + configured approved template; idempotent, best-effort, never throws).
    await sendWelcomeTemplate(claims.sub as string, newCompany.id)

    // One-shot marker so the dashboard shows the "Open in WhatsApp" card once.
    cookieStore2.set(WHATSAPP_WELCOME_COOKIE, '1', {
      httpOnly: true,
      maxAge: 600,
      path: '/',
      sameSite: 'lax',
    })
  }

  // Set a short-lived non-httpOnly cookie so TourProvider can detect onboarding completion client-side
  const cookieStore = await cookies()
  cookieStore.set('onboarding_complete', '1', {
    httpOnly: false,  // MUST be false — TourProvider reads via document.cookie
    maxAge: 60,       // 60s TTL — enough for the redirect + hydration
    path: '/',
    sameSite: 'lax',
  })

  updateTag('company')
  revalidatePath('/', 'layout')
  redirect('/dashboard')
}
