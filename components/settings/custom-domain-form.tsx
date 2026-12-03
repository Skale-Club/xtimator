'use client'


import { localizedNotice } from '@/lib/i18n/localized-notice'
import { pickUiError } from '@/lib/i18n/ui-error-message'
import { useTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import { useState, useTransition } from 'react'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

import { customDomainSchema, type CustomDomainFormValues } from '@/lib/schemas/custom-domain'
import { saveCustomDomain } from '@/lib/actions/custom-domain'

import { SettingsCard, SettingsSaveBar, SettingsStack } from '@/components/settings/settings-ui'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'

interface CustomDomainFormProps {
  settings: { id: string; custom_domain: string | null }
}

export function CustomDomainForm({ settings }: CustomDomainFormProps) {
  const { t } = useTranslation()
  const [isPending, startTransition] = useTransition()
  const router = useRouter()

  // Track savedDomain locally so DNS card updates immediately after save
  // without waiting for router.refresh() round-trip.
  const [savedDomain, setSavedDomain] = useState<string | null>(settings.custom_domain)

  const form = useForm<CustomDomainFormValues>({
    resolver: zodResolver(customDomainSchema) as Resolver<CustomDomainFormValues>,
    defaultValues: {
      custom_domain: settings.custom_domain ?? '',
    },
  })

  function onSubmit(values: CustomDomainFormValues) {
    startTransition(async () => {
      const result = await saveCustomDomain({
        custom_domain: values.custom_domain || null,
      })
      if ('error' in result) {
        toast.error(localizedNotice(t, pickUiError(result.error, [
          'Invalid domain.',
          'This is a read-only demo. Create a free account to make changes.',
          'Failed to save domain. Please try again.',
        ], 'Something went wrong. Please try again.')))
      } else {
        // Update local state immediately before router.refresh()
        setSavedDomain(values.custom_domain || null)
        form.reset(values)
        toast.success(localizedNotice(t, 'Domain saved.'))
        router.refresh()
      }
    })
  }

  // Apex detection: 2-part domain = apex (e.g. "mycompany.com")
  // Subdomain: 3+ parts (e.g. "estimates.mycompany.com")
  const isApex = savedDomain ? savedDomain.split('.').length === 2 : false
  const subdomainPart = savedDomain
    ? savedDomain.split('.').slice(0, -2).join('.') || savedDomain
    : ''

  return (
    <SettingsStack>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <SettingsCard
            title={t('Domain')}
            description={t('Leave it empty to stop using a custom domain.')}
          >
            <FormField
              control={form.control}
              name="custom_domain"
              render={({ field }) => (
                <FormItem>
                  <FormLabel><T text={"Hostname"} /></FormLabel>
                  <FormControl>
                    <Input placeholder="estimates.mycompany.com" inputMode="url" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} {...field} />
                  </FormControl>
                  <FormDescription>
                    <T text={"A subdomain like"} /> <code className="text-xs">estimates.mycompany.com</code> <T text={"or a domain like"} />{' '}
                    <code className="text-xs">mycompany.com</code><T text={", without"} /> <code className="text-xs">https://</code>.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </SettingsCard>
          <SettingsSaveBar
            dirty={form.formState.isDirty}
            pending={isPending}
            onDiscard={() => form.reset()}
            saveLabel={t('Save domain')}
          />
        </form>
      </Form>

      {savedDomain && (
        <SettingsCard title={t('DNS record')} description={t('Add this record where you bought your domain.')}>
          <div className="space-y-4">
            <div className="space-y-1 rounded-md bg-muted p-4 font-mono text-sm">
              <p><span className="text-muted-foreground"><T text={"Type:"} /></span> {isApex ? 'A' : 'CNAME'}</p>
              <p><span className="text-muted-foreground"><T text={"Name:"} /></span> {isApex ? '@' : subdomainPart}</p>
              <p><span className="text-muted-foreground"><T text={"Value:"} /></span> {isApex ? '188.245.112.3' : 'xtimator.com'}</p>
              <p><span className="text-muted-foreground"><T text={"TTL:"} /></span> <T text={"Auto / 3600"} /></p>
            </div>
            <p className="text-sm text-muted-foreground">
              <T text={"DNS changes can take 24 to 48 hours. The SSL certificate is issued automatically once the record resolves."} />
            </p>
          </div>
        </SettingsCard>
      )}
    </SettingsStack>
  )
}
