'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { T } from '@/components/i18n/t'
import { useMemo, useRef, useState, useTransition } from 'react'
import { useForm, useWatch, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Pipette, Upload } from 'lucide-react'
import { toast } from 'sonner'

import type { CompanySettings } from '@/lib/queries/company'
import { updateCompanySettings } from '@/lib/actions/settings'
import { resolveIndustries, splitIndustries, isKnownIndustry } from '@/lib/industries'
import { SYSTEM_COLORS } from '@/lib/system-colors'
import { DEFAULT_ESTIMATE_TEMPLATE_ID } from '@/lib/estimate/templates/registry'

import { SettingsCard, SettingsSaveBar, SettingsStack } from '@/components/settings/settings-ui'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { PhoneInput } from '@/components/ui/phone-input'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EstimateTemplatePicker } from '@/components/settings/estimate-template-picker'
import { IndustrySelector } from '@/components/onboarding/industry-selector'
import { ColorPickerPopover } from '@/components/ui/color-picker-popover'
import { useTranslation } from '@/lib/i18n/use-translation'
import { useClientReady } from '@/hooks/use-client-ready'

import { DEFAULT_CURRENCY_CODE, SUPPORTED_CURRENCIES } from '@/lib/money/currency'

const MAX_LOGO_SIZE = 2 * 1024 * 1024
const ACCEPTED_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/jpg']

const companyInfoSchema = z.object({
  name: z.string().min(1, 'Company name is required'),
  ownerName: z.string().optional().or(z.literal('')),
  phone: z.string().optional().or(z.literal('')),
  email: z.string().email('Invalid email').optional().or(z.literal('')),
  website: z.string().optional().or(z.literal('')),
  industries: z.array(z.string()),
  customIndustries: z.array(z.string()),
  address: z.string().optional().or(z.literal('')),
  city: z.string().optional().or(z.literal('')),
  state: z.string().optional().or(z.literal('')),
  zip: z.string().optional().or(z.literal('')),
  licenseNumber: z.string().optional().or(z.literal('')),
  insuranceInfo: z.string().optional().or(z.literal('')),
  brandPrimaryColor: z.string().optional(),
  defaultEstimateLanguage: z.enum(['en', 'pt', 'es']).optional().or(z.literal('')),
  currencyCode: z.enum(['USD', 'BRL', 'EUR', 'GBP', 'CAD', 'AUD', 'MXN', 'CHF', 'JPY', 'NZD']),
  estimateTemplateStyle: z.enum(['classic', 'modern']),
})

type CompanyInfoValues = z.infer<typeof companyInfoSchema>

interface CompanyInfoFormProps {
  company: CompanySettings
  /** Render every field disabled and hide the save action (public demo). */
  readOnly?: boolean
}

export function CompanyInfoForm({ company, readOnly = false }: CompanyInfoFormProps) {
  const { t } = useTranslation()
  const clientReady = useClientReady()
  const logoInputRef = useRef<HTMLInputElement>(null)
  const [logoFile, setLogoFile] = useState<File | null>(null)
  const [logoPreview, setLogoPreview] = useState<string | null>(company.logo_url)
  // The logo URL the server has stored. A new upload only exists as a blob
  // preview until saved, so later saves send this as the existing logo.
  const [savedLogoUrl, setSavedLogoUrl] = useState<string | null>(company.logo_url)
  const [isPending, startTransition] = useTransition()

  function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    if (!ACCEPTED_LOGO_TYPES.includes(file.type)) {
      toast.error(localizedNotice(t, 'Unsupported format. Please upload a PNG or JPG.'))
      return
    }
    if (file.size > MAX_LOGO_SIZE) {
      toast.error(localizedNotice(t, 'Logo must be under 2MB.'))
      return
    }
    setLogoFile(file)
    setLogoPreview(URL.createObjectURL(file))
  }

  // Split the persisted industries array back into multi-select state.
  // Falls back to the singular `industry` for rows not yet backfilled.
  const initialServices = useMemo(() => {
    const arr =
      company.industries && company.industries.length > 0
        ? company.industries
        : company.industry
          ? [company.industry]
          : []
    return splitIndustries(arr)
  }, [company.industries, company.industry])

  const [prefillNewServices, setPrefillNewServices] = useState(false)

  const form = useForm<CompanyInfoValues>({
    resolver: zodResolver(companyInfoSchema) as Resolver<CompanyInfoValues>,
    defaultValues: {
      name: company.name || '',
      ownerName: company.owner_name || '',
      phone: company.phone || '',
      email: company.email || '',
      website: company.website || '',
      industries: initialServices.selectedIds,
      customIndustries: initialServices.customIndustries,
      address: company.address || '',
      city: company.city || '',
      state: company.state || '',
      zip: company.zip || '',
      licenseNumber: company.license_number || '',
      insuranceInfo: company.insurance_info || '',
      brandPrimaryColor: company.brand_primary_color || SYSTEM_COLORS.primary,
      defaultEstimateLanguage: (company.default_estimate_language ?? '') as 'en' | 'pt' | 'es' | '',
      currencyCode: (company.currency_code ?? DEFAULT_CURRENCY_CODE) as CompanyInfoValues['currencyCode'],
      estimateTemplateStyle: (company.estimate_template_style as 'classic' | 'modern' | undefined) ?? DEFAULT_ESTIMATE_TEMPLATE_ID,
    },
  })

  const companyName = useWatch({ control: form.control, name: 'name' })
  const watchedIndustries = useWatch({ control: form.control, name: 'industries' }) ?? []
  const watchedCustoms = useWatch({ control: form.control, name: 'customIndustries' }) ?? []

  const initialResolved = useMemo(
    () => resolveIndustries([...initialServices.selectedIds, ...initialServices.customIndustries]),
    [initialServices]
  )
  const currentResolved = resolveIndustries([...watchedIndustries, ...watchedCustoms])
  const addedServices = currentResolved.filter((v) => !initialResolved.includes(v))
  const showPrefill = !readOnly && addedServices.length > 0

  function onSubmit(values: CompanyInfoValues) {
    startTransition(async () => {
      const fd = new FormData()
      fd.set('name', values.name)
      fd.set('ownerName', values.ownerName || '')
      fd.set('phone', values.phone || '')
      fd.set('email', values.email || '')
      fd.set('website', values.website || '')
      for (const id of values.industries) {
        fd.append('industries', id)
      }
      for (const custom of values.customIndustries) {
        fd.append('customIndustries', custom)
      }
      fd.set('prefillNewServices', prefillNewServices ? '1' : '')
      fd.set('address', values.address || '')
      fd.set('city', values.city || '')
      fd.set('state', values.state || '')
      fd.set('zip', values.zip || '')
      fd.set('licenseNumber', values.licenseNumber || '')
      fd.set('insuranceInfo', values.insuranceInfo || '')
      fd.set('brandPrimaryColor', values.brandPrimaryColor || SYSTEM_COLORS.primary)
      fd.set('defaultEstimateLanguage', values.defaultEstimateLanguage || '')
      fd.set('currencyCode', values.currencyCode)
      fd.set('estimateTemplateStyle', values.estimateTemplateStyle)
      fd.set('existingLogoUrl', logoPreview && !logoFile ? savedLogoUrl || '' : '')

      if (logoFile) {
        fd.set('logo', logoFile)
      }

      const result = await updateCompanySettings(fd)
      if (result.error) {
        toast.error(localizedNotice(t, result.error))
      } else {
        toast.success(localizedNotice(t, 'Company information saved.'))
        // New baseline: the save bar goes back to "All changes saved".
        const stored = 'logoUrl' in result ? (result.logoUrl ?? null) : savedLogoUrl
        setSavedLogoUrl(stored)
        setLogoFile(null)
        setLogoPreview(stored)
        setPrefillNewServices(false)
        form.reset(values)
      }
    })
  }

  const logoDirty = logoFile !== null || logoPreview !== savedLogoUrl
  const dirty = form.formState.isDirty || logoDirty

  function discardChanges() {
    form.reset()
    setLogoFile(null)
    setLogoPreview(savedLogoUrl)
    setPrefillNewServices(false)
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)}>
        <fieldset disabled={readOnly || !clientReady} className="m-0 min-w-0 border-0 p-0">
          <SettingsStack>
            <SettingsCard
              title={t('Brand')}
              description={t('Your logo and color appear on estimates, PDFs and client links.')}
            >
              {/* Two squares side by side at every width, phone included. */}
              <div className="grid grid-cols-2 gap-4">
                {/* Logo card */}
                <div className="relative flex flex-col overflow-hidden rounded-[var(--radius-md)] border border-dashed border-border">
                  <button
                    type="button"
                    aria-label={t('Upload company logo')}
                    onClick={() => logoInputRef.current?.click()}
                    className="group relative flex min-h-[160px] flex-1 flex-col items-center justify-center gap-3 p-6 transition-colors hover:bg-muted/20"
                  >
                    {logoPreview ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={logoPreview}
                          alt={t('Company logo')}
                          className="h-24 w-auto max-w-[200px] rounded-md object-contain"
                        />
                        <div className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
                          <span className="text-sm font-medium text-white">{t('Change logo')}</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="rounded-full bg-muted p-4">
                          <Upload className="h-6 w-6 text-muted-foreground" />
                        </div>
                        <div className="text-center">
                          <p className="text-sm font-medium text-foreground">{t('Company Logo')}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground"><T text={"PNG or JPG · max 2MB"} /></p>
                        </div>
                      </>
                    )}
                  </button>

                  {logoPreview && (
                    <div className="flex items-center justify-center gap-4 border-t border-border bg-muted/10 py-2.5">
                      <button
                        type="button"
                        onClick={() => logoInputRef.current?.click()}
                        className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {t('Change')}
                      </button>
                      <span className="text-xs text-muted-foreground/40">·</span>
                      <button
                        type="button"
                        onClick={() => { setLogoFile(null); setLogoPreview(null) }}
                        className="text-xs text-muted-foreground transition-colors hover:text-destructive"
                      >
                        {t('Remove')}
                      </button>
                    </div>
                  )}

                  <input
                    ref={logoInputRef}
                    type="file"
                    accept=".png,.jpg,.jpeg"
                    className="hidden"
                    onChange={handleLogoChange}
                  />
                </div>

                {/* Brand Color card */}
                <FormField
                  control={form.control}
                  name="brandPrimaryColor"
                  render={({ field }) => (
                    <FormItem className="m-0">
                      <ColorPickerPopover
                        value={field.value || SYSTEM_COLORS.primary}
                        onChange={field.onChange}
                        hexInput
                      >
                        <button
                          type="button"
                          aria-label={t('Change color')}
                          className="group relative flex min-h-[160px] w-full cursor-pointer flex-col overflow-hidden rounded-[var(--radius-md)] border border-border text-left"
                        >
                          <div
                            className="relative flex-1"
                            style={{ backgroundColor: field.value || SYSTEM_COLORS.primary }}
                          >
                            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
                              <Pipette className="h-4 w-4 text-white" />
                              <span className="text-sm font-medium text-white">{t('Change color')}</span>
                            </div>
                          </div>
                          <div className="w-full border-t border-border bg-card/50 px-4 py-3">
                            <p className="text-xs text-muted-foreground">{t('Brand Color')}</p>
                            <p className="mt-0.5 font-mono text-sm font-semibold tracking-wide">
                              {(field.value || SYSTEM_COLORS.primary).toUpperCase()}
                            </p>
                          </div>
                        </button>
                      </ColorPickerPopover>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </SettingsCard>

            <SettingsCard
              title={t('Business details')}
              description={t('Shown in the header of every estimate you send.')}
            >
              <div className="space-y-6">
                <div className="grid items-start gap-x-5 gap-y-6 sm:grid-cols-2">
                  {/* Company Name */}
                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Company Name')} *</FormLabel>
                        <FormControl>
                          <Input placeholder={t('Your Company')} autoComplete="organization" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Owner Name */}
                  <FormField
                    control={form.control}
                    name="ownerName"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Owner Name')}</FormLabel>
                        <FormControl>
                          <Input placeholder="John Doe" autoComplete="name" {...field} />
                        </FormControl>
                        <FormDescription className="text-xs text-muted-foreground">
                          {t('Appears on generated estimates when the owner name is included.')}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                </div>
                {/* Phone, Email & Website — same row on desktop */}
                <div className="grid items-start gap-x-5 gap-y-6 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="phone"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Phone')}</FormLabel>
                        <FormControl>
                          <PhoneInput
                            value={field.value ?? ''}
                            onChange={field.onChange}
                            placeholder="(555) 123-4567"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Email')}</FormLabel>
                        <FormControl>
                          <Input placeholder="info@company.com" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="website"
                    render={({ field }) => (
                      <FormItem className="sm:col-span-2">
                        <FormLabel>{t('Website')}</FormLabel>
                        <FormControl>
                          <Input placeholder="https://company.com" inputMode="url" autoComplete="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Address */}
                <FormField
                  control={form.control}
                  name="address"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Address')}</FormLabel>
                      <FormControl>
                        <Input placeholder="123 Main St" autoComplete="street-address" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* City, State, Zip */}
                <div className="grid items-start gap-x-5 gap-y-6 sm:grid-cols-3">
                  <FormField
                    control={form.control}
                    name="city"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('City')}</FormLabel>
                        <FormControl>
                          <Input placeholder={t('City')} autoComplete="address-level2" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="state"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('State')}</FormLabel>
                        <FormControl>
                          <Input placeholder="CA" autoComplete="address-level1" autoCapitalize="characters" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="zip"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Zip')}</FormLabel>
                        <FormControl>
                          <Input placeholder="90210" inputMode="numeric" autoComplete="postal-code" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* License & Insurance */}
                <div className="grid items-start gap-x-5 gap-y-6 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="licenseNumber"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('License Number')}</FormLabel>
                        <FormControl>
                          <Input placeholder={t('License #')} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="insuranceInfo"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Insurance Info')}</FormLabel>
                        <FormControl>
                          <Input placeholder={t('Insurance details')} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

              </div>
            </SettingsCard>

            <SettingsCard
              title={t('Services')}
              description={t('Select all the services your business offers. Used to tailor estimates and price-book starters.')}
            >
              {/* Services (multi-select) */}
              <FormItem>
                <FormLabel className="sr-only">{t('Services')}</FormLabel>
                <div>
                  <IndustrySelector
                    value={watchedIndustries}
                    customValues={watchedCustoms}
                    onChange={(ids) =>
                      form.setValue('industries', ids, { shouldDirty: true })
                    }
                    onCustomChange={(customs) =>
                      form.setValue('customIndustries', customs, { shouldDirty: true })
                    }
                  />
                  {(() => {
                    // Soft warning for custom / unrecognized industries (uses the
                    // isKnownIndustry helper). Custom entries are allowed but don't
                    // map to a built-in template/knowledge scope; flag them so a
                    // mismatch (e.g. "Technology" for a cleaner) is caught.
                    const unknown = [...watchedIndustries, ...watchedCustoms].filter(
                      (v) => v.trim() !== '' && !isKnownIndustry(v),
                    )
                    return unknown.length > 0 ? (
                      <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                        {t('Custom service')}: {unknown.join(', ')} —{' '}
                        {t("won't match a built-in template. Pick a standard trade if one fits, for better AI estimates.")}
                      </p>
                    ) : null
                  })()}
                </div>
                {showPrefill && (
                  <label
                    htmlFor="settings-prefill"
                    className="mt-3 flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3"
                  >
                    <Checkbox
                      id="settings-prefill"
                      checked={prefillNewServices}
                      onCheckedChange={(checked) => setPrefillNewServices(checked === true)}
                      className="mt-0.5"
                    />
                    <span className="text-sm">
                      <span className="font-medium text-foreground">
                        {t('Add starter prices for the service(s) you just added.')}
                      </span>{' '}
                      <span className="text-muted-foreground">
                        {t("We'll add common services and average market prices for the newly selected service(s). These are starting points — edit them anytime.")}
                      </span>
                    </span>
                  </label>
                )}
              </FormItem>

            </SettingsCard>

            <SettingsCard
              title={t('Language, currency and design')}
              description={t('Defaults for every new estimate.')}
            >
              <div className="space-y-6">
                <div className="grid items-start gap-x-5 gap-y-6 sm:grid-cols-2">
                  {/* Default Estimate Language */}
                  <FormField
                    control={form.control}
                    name="defaultEstimateLanguage"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Default estimate language')}</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value ?? ''}>
                          <FormControl>
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder={t('English (default)')} />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="en">{t('English (default)')}</SelectItem>
                            <SelectItem value="pt"><T text={"Português (Brazil)"} /></SelectItem>
                            <SelectItem value="es">Español</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Currency */}
                  <FormField
                    control={form.control}
                    name="currencyCode"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel><T text={"Currency"} /></FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder={t('USD - US Dollar')} />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {SUPPORTED_CURRENCIES.map((currency) => (
                              <SelectItem key={currency.code} value={currency.code}>
                                {currency.code} - {currency.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                </div>
                {/* Estimate Design (visual template for PDF/share rendering) */}
                <FormField
                  control={form.control}
                  name="estimateTemplateStyle"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Estimate Design')}</FormLabel>
                      <FormDescription className="text-xs text-muted-foreground">
                        {t('Choose the visual style used for PDF and shared estimate links.')}
                      </FormDescription>
                      <EstimateTemplatePicker value={field.value} onValueChange={field.onChange} />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </SettingsCard>
          </SettingsStack>
        </fieldset>

        {readOnly ? (
          <p className="mt-6 text-sm text-muted-foreground">
            {t('This is a read-only demo. Create a free account to edit your profile.')}
          </p>
        ) : (
          <SettingsSaveBar
            className="mt-6"
            dirty={dirty}
            pending={isPending}
            onDiscard={discardChanges}
            saveLabel={t('Save changes')}
            savingLabel={t('Saving…')}
            unsavedLabel={t('Unsaved changes')}
            savedLabel={t('All changes saved')}
            discardLabel={t('Discard')}
          />
        )}
      </form>
    </Form>
  )
}
