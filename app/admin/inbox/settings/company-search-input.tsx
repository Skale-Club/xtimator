'use client'

import { Input } from '@/components/ui/input'
import { useTranslation } from '@/lib/i18n/use-translation'

export function CompanySearchInput({ defaultValue }: { defaultValue: string }) {
  const { t } = useTranslation()
  return (
    <Input
      name="companySearch"
      aria-label={t('Company name')}
      defaultValue={defaultValue}
      placeholder={t('Find a company by name')}
    />
  )
}
