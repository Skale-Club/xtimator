'use server'

import { createClient } from '@/lib/supabase/server'
import { requireServiceClient } from '@/lib/supabase/service'
import { serverStorage } from '@/lib/storage/server'
import { isOwnLogoProxyPath, storageProxyPath } from '@/lib/storage/asset-url'
import { convertImageToWebp } from '@/lib/image/webp'
import { imagePositionSchema } from '@/lib/schemas/admin'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { revalidatePath, updateTag } from 'next/cache'
import { normalizeCurrencyCode } from '@/lib/money/currency'
import { resolveIndustries } from '@/lib/industries'
import { appendIndustryPriceBook } from '@/lib/price-book-seed'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { assertWritable } from '@/lib/demo/guard'
import { billingEditDenied } from '@/lib/billing/access-guard'
import { getStripeClient } from '@/lib/billing/stripe-client'
import { hasLiveStripeSubscription, isLiveStripeSubscription } from '@/lib/billing/subscription-checkout'
import { sendProfileUpdatedEmail, diffProfileFields } from '@/lib/email/account-emails'
import { isEstimateTemplateId, DEFAULT_ESTIMATE_TEMPLATE_ID } from '@/lib/estimate/templates/registry'
import { blockFlagForTextChange, mergeDocumentBlocks } from '@/lib/estimate/document-blocks-store'
import { hasText, type DocumentBlocksRaw } from '@/lib/estimate/document-blocks'
import { isEstimateOfferTimeZone } from '@/lib/estimate/offer-expiry'

// Product rule 2026-11-20: a paywalled company is read-only everywhere, and
// that includes its business settings (company details, defaults, terms,
// delivery, trade). `billing: false` is for the person's own preferences
// (notification alerts), which stay open like their account and billing.
async function getAuthContext({ billing = true }: { billing?: boolean } = {}) {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' as const }

  const activeCompanyId = await getActiveCompanyId()
  if (!activeCompanyId) return { error: 'No company found' as const }

  // getActiveCompanyId() already validated membership (company_members FK →
  // companies), so the company row provably exists — skip a redundant SELECT.
  const company = { id: activeCompanyId }

  const denied = await assertWritable()
  if (denied) return denied

  if (billing) {
    const billingDenied = await billingEditDenied(company.id)
    if (billingDenied) return billingDenied
  }

  return { supabase, company, claims }
}

export async function updateCompanySettings(formData: FormData) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company, claims } = ctx

  // Extract fields from FormData
  const name = formData.get('name') as string
  const ownerName = formData.get('ownerName') as string | null
  const phone = formData.get('phone') as string | null
  const email = formData.get('email') as string | null
  const website = formData.get('website') as string | null
  const address = formData.get('address') as string | null
  const city = formData.get('city') as string | null
  const state = formData.get('state') as string | null
  const zip = formData.get('zip') as string | null
  const licenseNumber = formData.get('licenseNumber') as string | null
  const insuranceInfo = formData.get('insuranceInfo') as string | null
  // Services: multiple repeated 'industries' entries (card ids) + the 'other'
  // free-text. Resolve to the canonical array; `industry` stays the primary.
  const industryIds = formData.getAll('industries').map((v) => String(v))
  const customIndustries = formData
    .getAll('customIndustries')
    .map((v) => String(v).trim())
    .filter(Boolean)
  const prefillNewServices = formData.get('prefillNewServices') === '1'
  const resolvedIndustries = resolveIndustries([...industryIds, ...customIndustries])
  const primaryIndustry = resolvedIndustries[0] ?? null
  const brandPrimaryColor = formData.get('brandPrimaryColor') as string | null
  const existingLogoUrl = formData.get('existingLogoUrl') as string | null
  const defaultEstimateLanguage = formData.get('defaultEstimateLanguage') as string | null
  const currencyCode = normalizeCurrencyCode(formData.get('currencyCode'))
  const estimateTemplateStyleRaw = formData.get('estimateTemplateStyle') as string | null
  const estimateTemplateStyle = isEstimateTemplateId(estimateTemplateStyleRaw)
    ? estimateTemplateStyleRaw
    : DEFAULT_ESTIMATE_TEMPLATE_ID

  // Handle logo upload
  //
  // `existingLogoUrl` comes from the browser, and the PDF renderer later fetches
  // whatever is stored here server-side (SSRF). Accept only: empty (logo
  // removed), exactly the stored value, or a storage proxy path under THIS
  // company's prefix. Anything else keeps the stored value.
  let logoUrl: string | null = existingLogoUrl
  if (existingLogoUrl) {
    const { data: stored } = await supabase
      .from('companies')
      .select('logo_url')
      .eq('id', company.id)
      .single()
    const storedLogoUrl = (stored?.logo_url as string | null | undefined) ?? null
    const trusted =
      existingLogoUrl === storedLogoUrl || isOwnLogoProxyPath(existingLogoUrl, [company.id])
    logoUrl = trusted ? existingLogoUrl : storedLogoUrl
  }
  const logoFile = formData.get('logo') as File | null
  if (logoFile && logoFile.size > 0) {
    const storagePath = `${company.id}/logo.webp`

    // Phase 188 (PROV-01): serverStorage() honors the server-wide provider
    // selection. In Supabase mode this is byte-identical to the prior Supabase-only factory call
    // — same user-scoped client, same storage.objects RLS. In R2 mode the client
    // is ignored and that RLS layer does not exist, so getAuthContext()'s
    // assertWritable() + getActiveCompanyId() company-membership check above is
    // the sole authorization gate for this object.
    const storage = serverStorage(supabase)
    try {
      const webpBuffer = await convertImageToWebp(logoFile)
      await storage.upload('logos', storagePath, webpBuffer, { contentType: 'image/webp', upsert: true })
      // Phase 190 (URL-01): persist a same-origin path, never a storage-backend
      // hostname. storageProxyPath() THROWS on a key the asset proxy could not
      // serve; every key built in these actions is already sanitized, so that is
      // a guard rather than a live branch. It sits INSIDE the try so a throw
      // returns the same error string instead of escaping the server action.
      logoUrl = storageProxyPath('logos', storagePath)
    } catch (err) {
      console.error('[settings] logo upload error:', err)
      return { error: 'Failed to upload logo. Please try again.' }
    }
  }

  // Fetch current values before update so we can detect which fields changed
  // (and which services were newly added, for the optional price-book prefill).
  const { data: currentCompany } = await supabase
    .from('companies')
    .select('name, owner_name, phone, email, website, industry, industries')
    .eq('id', company.id)
    .single()

  const { error } = await supabase
    .from('companies')
    .update({
      name: name || 'My Company',
      owner_name: ownerName || null,
      phone: phone || null,
      email: email || null,
      website: website || null,
      address: address || null,
      city: city || null,
      state: state || null,
      zip: zip || null,
      license_number: licenseNumber || null,
      insurance_info: insuranceInfo || null,
      industry: primaryIndustry,
      industries: resolvedIndustries,
      brand_primary_color: brandPrimaryColor || SYSTEM_COLORS.primary,
      logo_url: logoUrl || null,
      estimate_template_style: estimateTemplateStyle,
      currency_code: currencyCode,
      default_estimate_language:
        defaultEstimateLanguage && defaultEstimateLanguage !== ''
          ? defaultEstimateLanguage
          : null,
    })
    .eq('id', company.id)

  if (error) {
    return { error: 'Failed to save company settings. Please try again.' }
  }

  // NOTE: the company phone is the client-facing contact shown on estimates — it is
  // intentionally NOT synced to company_whatsapp. WhatsApp routing numbers are per-user:
  // each user sets their own via the dedicated "WhatsApp Number" field (saveWhatsAppNumber).
  // The company phone seeds the owner's per-user WhatsApp number only once, at account
  // creation (see lib/actions/company.ts), and is independent thereafter.

  // Detect changed fields and send a profile-update notification email
  if (currentCompany) {
    const changes = diffProfileFields(
      {
        name: currentCompany.name,
        ownerName: currentCompany.owner_name,
        phone: currentCompany.phone,
        email: currentCompany.email,
        website: currentCompany.website,
      },
      {
        name: name || 'My Company',
        ownerName,
        phone,
        email,
        website,
      }
    )

    if (changes.length > 0) {
      const userEmail = (claims as Record<string, unknown>).email as string | undefined
      sendProfileUpdatedEmail({
        toEmail: userEmail ?? '',
        ownerName: ownerName ?? undefined,
        changes,
      }).catch(() => undefined)
    }
  }

  await supabase
    .from('company_price_book')
    .update({ currency_code: currencyCode })
    .eq('company_id', company.id)

  // Optional: when the user added new service(s) and opted in, append starter
  // prices for ONLY the newly added services. Never auto-seeds; existing
  // folders are left untouched (appendIndustryPriceBook skips name collisions).
  if (prefillNewServices) {
    const previousIndustries =
      (currentCompany?.industries as string[] | null) ??
      (currentCompany?.industry ? [currentCompany.industry as string] : [])
    const addedIndustries = resolvedIndustries.filter(
      (v) => !previousIndustries.includes(v)
    )
    if (addedIndustries.length > 0) {
      await appendIndustryPriceBook(supabase, company.id, addedIndustries, currencyCode)
    }
  }

  updateTag('company')
  revalidatePath('/settings')
  revalidatePath('/dashboard')
  // The stored logo URL, so the form can keep sending it on later saves
  // (a just-uploaded logo only exists client-side as a blob preview).
  return { success: true, logoUrl: logoUrl || null }
}

/**
 * QUICK-psh-03 — one-tap Apply for the Settings -> Company trade suggestion
 * (lib/queries/company.ts getTradeSuggestion). Sets companies.industry directly
 * to the detected trade (the field generateEstimateForProject reads as the soft
 * prior + compares detected_trade against) and folds it into `industries` so
 * the Services multi-select stays consistent.
 */
export async function applyTradeSuggestion(trade: string) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  const normalizedTrade = trade.trim().toLowerCase()
  if (!normalizedTrade) return { error: 'Invalid trade' }

  const { data: currentCompany } = await supabase
    .from('companies')
    .select('industries, industry')
    .eq('id', company.id)
    .single()
  const previousIndustries =
    (currentCompany?.industries as string[] | null) ??
    (currentCompany?.industry ? [currentCompany.industry as string] : [])
  const nextIndustries = resolveIndustries(
    previousIndustries.includes(normalizedTrade)
      ? previousIndustries
      : [...previousIndustries, normalizedTrade]
  )

  const { error } = await supabase
    .from('companies')
    .update({ industry: normalizedTrade, industries: nextIndustries })
    .eq('id', company.id)

  if (error) {
    return { error: 'Failed to update primary trade. Please try again.' }
  }

  updateTag('company')
  revalidatePath('/settings')
  return { success: true }
}

/**
 * QUICK-psh-03 — Dismiss for the Settings -> Company trade suggestion. Stamps
 * `trade_suggestion_dismissed_at` so getTradeSuggestion only counts
 * trade_mismatch_detected rows recorded AFTER this dismissal (a fresh mismatch
 * pattern later can still resurface the suggestion).
 */
export async function dismissTradeSuggestion() {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  const { error } = await supabase
    .from('companies')
    .update({ trade_suggestion_dismissed_at: new Date().toISOString() })
    .eq('id', company.id)

  if (error) {
    return { error: 'Failed to dismiss suggestion. Please try again.' }
  }

  revalidatePath('/settings')
  return { success: true }
}

export async function updateDefaults(data: {
  defaultTaxRate: number
  defaultPaymentTerms: string
  defaultWarrantyTerms: string
  defaultValidityDays: number
  defaultOfferTimeZone?: string
  emailDeliveryEnabled?: boolean
}) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  // Validate
  if (data.defaultTaxRate < 0 || data.defaultTaxRate > 1) {
    return { error: 'Tax rate must be between 0% and 100%.' }
  }
  if (data.defaultValidityDays < 1) {
    return { error: 'Validity period must be at least 1 day.' }
  }
  if (data.defaultOfferTimeZone !== undefined && !isEstimateOfferTimeZone(data.defaultOfferTimeZone)) {
    return { error: 'Select a valid estimate time zone.' }
  }

  // SEED-056: the block flag follows the text. Read the previous text first so
  // an unchanged save does not flip a switch the owner turned off on purpose.
  const { data: previous } = await supabase
    .from('companies')
    .select('default_payment_terms, default_warranty_terms')
    .eq('id', company.id)
    .single()

  const { error } = await supabase
    .from('companies')
    .update({
      default_tax_rate: data.defaultTaxRate,
      default_payment_terms: data.defaultPaymentTerms || null,
      default_warranty_terms: data.defaultWarrantyTerms || null,
      default_validity_days: data.defaultValidityDays,
      ...(data.defaultOfferTimeZone !== undefined && { default_offer_time_zone: data.defaultOfferTimeZone }),
      ...(data.emailDeliveryEnabled !== undefined && {
        email_delivery_enabled: data.emailDeliveryEnabled,
      }),
    })
    .eq('id', company.id)

  if (error) {
    return { error: 'Failed to save defaults. Please try again.' }
  }

  const blockPatch: DocumentBlocksRaw = {}
  const paymentFlag = blockFlagForTextChange(previous?.default_payment_terms, data.defaultPaymentTerms)
  const warrantyFlag = blockFlagForTextChange(previous?.default_warranty_terms, data.defaultWarrantyTerms)
  if (paymentFlag !== undefined) blockPatch.payment_terms = paymentFlag
  if (warrantyFlag !== undefined) blockPatch.warranty_terms = warrantyFlag
  if (Object.keys(blockPatch).length > 0) {
    const merged = await mergeDocumentBlocks(supabase, company.id, blockPatch)
    if (merged.error) {
      console.error('[settings] updateDefaults document_blocks merge error:', merged.error)
      return { error: 'Failed to save defaults. Please try again.' }
    }
  }

  revalidatePath('/settings')
  return { success: true }
}

export async function updateNotifications(data: {
  notifyOnView: boolean
  notifyOnAccept: boolean
  notifyOnDecline: boolean
}) {
  const ctx = await getAuthContext({ billing: false })
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  const { error } = await supabase
    .from('companies')
    .update({
      notify_on_view: data.notifyOnView,
      notify_on_accept: data.notifyOnAccept,
      notify_on_decline: data.notifyOnDecline,
    })
    .eq('id', company.id)

  if (error) {
    return { error: 'Failed to save notification preferences. Please try again.' }
  }

  revalidatePath('/settings')
  return { success: true }
}

export async function updateEstimateTerms(data: {
  estimateTermsEnabled: boolean
  estimateTermsText: string
}) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  const { error } = await supabase
    .from('companies')
    .update({
      estimate_terms_enabled: data.estimateTermsEnabled,
      estimate_terms_text: data.estimateTermsText.trim() || null,
    })
    .eq('id', company.id)

  if (error) {
    console.error('[settings] updateEstimateTerms DB error:', error)
    return { error: 'Failed to save estimate terms. Please try again.' }
  }

  // SEED-056: the fine-print block is on exactly when it is enabled AND has text.
  const merged = await mergeDocumentBlocks(supabase, company.id, {
    estimate_terms: data.estimateTermsEnabled && hasText(data.estimateTermsText),
  })
  if (merged.error) {
    console.error('[settings] updateEstimateTerms document_blocks merge error:', merged.error)
    return { error: 'Failed to save estimate terms. Please try again.' }
  }

  revalidatePath('/settings')
  return { success: true }
}

export async function updateDeliverySettings(data: {
  emailDeliveryEnabled: boolean
  smsDeliveryEnabled: boolean
}) {
  const ctx = await getAuthContext()
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, company } = ctx

  const { error } = await supabase
    .from('companies')
    .update({
      email_delivery_enabled: data.emailDeliveryEnabled,
      sms_delivery_enabled: data.smsDeliveryEnabled,
    })
    .eq('id', company.id)

  if (error) {
    console.error('[settings] updateDeliverySettings DB error:', error)
    return { error: 'Failed to save delivery settings. Please try again.' }
  }

  revalidatePath('/settings')
  return { success: true }
}

export async function changePassword(data: {
  currentPassword: string
  newPassword: string
}) {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' }

  const denied = await assertWritable()
  if (denied) return denied

  // Verify current password by signing in
  const userEmail = (claims as Record<string, unknown>).email as string | undefined
  if (userEmail) {
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: userEmail,
      password: data.currentPassword,
    })
    if (signInError) {
      return { error: 'Current password is incorrect.' }
    }
  }

  const { error } = await supabase.auth.updateUser({
    password: data.newPassword,
  })

  if (error) {
    return { error: error.message }
  }

  return { success: true }
}

export async function changeEmail(data: { newEmail: string }) {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' }

  const denied = await assertWritable()
  if (denied) return denied

  const { error } = await supabase.auth.updateUser({
    email: data.newEmail,
  })

  if (error) {
    return { error: error.message }
  }

  return { success: true, message: 'Confirmation email sent to your new address.' }
}

export async function updateProfile(formData: FormData) {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' }

  const denied = await assertWritable()
  if (denied) return denied

  const fullName = (formData.get('fullName') as string | null)?.trim() || null
  const phone = (formData.get('phone') as string | null)?.trim() || null

  const updateData: Record<string, unknown> = { full_name: fullName, phone }

  const avatarFile = formData.get('avatar') as File | null
  if (avatarFile && avatarFile.size > 0) {
    const storagePath = `user-avatars/${claims.sub}/avatar.webp`
    // Phase 188 (PROV-01): serverStorage() honors the server-wide provider
    // selection. In Supabase mode this is byte-identical to the prior Supabase-only factory call
    // — same user-scoped client, same storage.objects RLS. In R2 mode the client
    // is ignored and that RLS layer does not exist, so the explicit
    // assertWritable() call above (updateProfile) is the sole authorization
    // gate for this object.
    const storage = serverStorage(supabase)
    try {
      const webpBuffer = await convertImageToWebp(avatarFile)
      await storage.upload('logos', storagePath, webpBuffer, {
        contentType: 'image/webp',
        upsert: true,
      })
      updateData.avatar_url = storageProxyPath('logos', storagePath)
    } catch {
      return { error: 'Failed to upload photo. Please try again.' }
    }
  }

  const rawAvatarPosition = formData.get('avatarPosition')
  if (typeof rawAvatarPosition === 'string' && rawAvatarPosition) {
    const parsedPosition = imagePositionSchema.safeParse(JSON.parse(rawAvatarPosition))
    if (parsedPosition.success && parsedPosition.data) {
      updateData.avatar_position = parsedPosition.data
    }
  }

  const { error } = await supabase.auth.updateUser({ data: updateData })
  if (error) return { error: error.message }

  // NOTE: this profile `phone` is the user's profile / account-recovery phone only.
  // It is intentionally NOT synced to company_whatsapp.owner_phone. The WhatsApp
  // routing number is per-user and owned exclusively by saveWhatsAppNumber (the
  // dedicated "WhatsApp Number" field), so there is a single writer per user — having
  // two writers target different rows risked duplicate owner_phone rows, which breaks
  // the inbound .maybeSingle() lookup in app/api/webhooks/whatsapp/route.ts.

  revalidatePath('/settings/account')
  return { ok: true }
}

export async function deleteAccount() {
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null
  if (!claims) return { error: 'Not authenticated' }

  const denied = await assertWritable()
  if (denied) return denied

  const serviceClient = requireServiceClient()

  // Security-hardening fix-pack F2 (finding #2): companies.user_id REFERENCES
  // auth.users ON DELETE CASCADE (20260409000001:12), so auth.admin.deleteUser
  // below would otherwise cascade straight into public.estimates INSIDE
  // GoTrue's own transaction -- where this app never gets a chance to SET
  // LOCAL the signed-estimate-delete escape hatch -- and fail forever for any
  // owner with a signed estimate. Erase all owned companies in one guarded
  // transaction before deleting the identity. The existing erasure RPC
  // opts into the signed-estimate escape hatch inside that transaction.
  const { data: ownedCompanies, error: companiesError } = await serviceClient
    .from('companies')
    .select('id, stripe_customer_id, stripe_subscription_id, stripe_subscription_status')
    .eq('user_id', claims.sub as string)

  if (companiesError) {
    return { error: 'Failed to delete account. Please try again.' }
  }

  // Erasing the company does not touch Stripe, so a live subscription would keep
  // billing a customer whose account no longer exists. Make the owner cancel it in
  // Billing first; only canceled/ended subscriptions may be erased with the account.
  const companies = ownedCompanies ?? []
  const localSubscription = companies.some(
    (company) =>
      company.stripe_subscription_id &&
      !['canceled', 'incomplete_expired'].includes(company.stripe_subscription_status ?? ''),
  )
  const livePlanMessage = 'Cancel your paid plan in Settings → Billing before deleting your account.'
  const pendingPaymentMessage = 'Resolve pending payments in Settings → Billing before deleting your account.'
  if (localSubscription) {
    return { error: livePlanMessage }
  }

  const companyIds = companies.map(company => company.id)
  if (companyIds.length) {
    try {
      const { data: pending, error: pendingError } = await serviceClient
        .from('billing_operations').select('id').in('company_id', companyIds)
        .in('status', ['pending', 'checkout']).limit(1)
      if (pendingError) throw pendingError
      if (pending?.length) return { error: pendingPaymentMessage }

      let stripe: Awaited<ReturnType<typeof getStripeClient>> | undefined
      for (const company of companies) {
        const customer = company.stripe_customer_id
        if (!customer && !company.stripe_subscription_id) continue
        stripe ??= await getStripeClient()
        if (customer) {
          for await (const session of stripe.checkout.sessions.list({ customer, status: 'open', limit: 100 })) {
            if (session.mode === 'subscription' || session.mode === 'payment') return { error: pendingPaymentMessage }
          }
          // Check subscriptions after open sessions so a checkout that just
          // completed can still be detected before its webhook arrives.
          if (await hasLiveStripeSubscription(stripe, customer)) return { error: livePlanMessage }
        } else {
          const subscription = await stripe.subscriptions.retrieve(company.stripe_subscription_id)
          if (isLiveStripeSubscription(subscription.status)) return { error: livePlanMessage }
        }
      }
    } catch (error) {
      console.error('[delete-account] billing verification failed:', error)
      return { error: 'Could not verify your payments. Please try again before deleting your account.' }
    }
  }

  const { error: eraseError } = await serviceClient.rpc('erase_owned_companies_after_billing_check', {
    p_user_id: claims.sub as string,
    p_checked_company_ids: companyIds,
  })
  if (eraseError?.code === 'P0041') return { error: pendingPaymentMessage }
  if (eraseError?.code === 'P0042') return { error: livePlanMessage }
  if (eraseError) return { error: 'Failed to delete account. Please try again.' }

  const { error } = await serviceClient.auth.admin.deleteUser(claims.sub as string)

  if (error) {
    return { error: 'Failed to delete account. Please try again.' }
  }

  return { success: true, redirect: '/?auth=login' }
}
