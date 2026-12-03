'use client'


import { T } from '@/components/i18n/t'
import { useTranslation } from '@/lib/i18n/use-translation'
import type { UseFormReturn } from 'react-hook-form'
import type { OnboardingValues } from '@/lib/schemas/onboarding'
import { Input } from '@/components/ui/input'
import { PhoneInput } from '@/components/ui/phone-input'
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'

interface StepBusinessInfoProps {
  form: UseFormReturn<OnboardingValues>
}

export function StepBusinessInfo({ form }: StepBusinessInfoProps) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold leading-[1.2]"><T text={"Business Information"} /></h2>
        <p className="mt-1 text-sm text-muted-foreground">
          <T text={"Tell us about your business. Only the company name is required."} />
        </p>
      </div>

      <FormField
        control={form.control}
        name="companyName"
        render={({ field }) => (
          <FormItem>
            <FormLabel><T text={"Company Name *"} /></FormLabel>
            <FormControl>
              <Input
                placeholder={t('e.g. Smith Painting LLC')}
                className="min-h-[44px]"
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="ownerName"
        render={({ field }) => (
          <FormItem>
            <FormLabel><T text={"Owner Name"} /></FormLabel>
            <FormControl>
              <Input
                placeholder={t('e.g. John Smith')}
                className="min-h-[44px]"
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="phone"
        render={({ field }) => (
          <FormItem>
            <FormLabel><T text={"Business phone"} /></FormLabel>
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
            <FormLabel><T text={"Email"} /></FormLabel>
            <FormControl>
              <Input
                type="email"
                placeholder={t('john@smithpainting.com')}
                className="min-h-[44px]"
                autoComplete="email"
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="website"
        render={({ field }) => (
          <FormItem>
            <FormLabel><T text={"Website"} /></FormLabel>
            <FormControl>
              <Input
                type="url"
                placeholder="https://smithpainting.com"
                className="min-h-[44px]"
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  )
}
