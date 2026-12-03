
import { T } from '@/components/i18n/t'
import { redirect } from 'next/navigation'
import { getActiveCompanyId } from '@/lib/queries/active-company'
import { isDemoCompany } from '@/lib/demo/config'
import { ThemeToggleRadioGroup } from '@/components/app-shell/theme-toggle'
import { SettingsCard, SettingsHeader } from '@/components/settings/settings-ui'

export const metadata = { title: 'Appearance | Settings' }

export default async function AppearanceTabPage() {
  const companyId = await getActiveCompanyId()
  if (isDemoCompany(companyId)) redirect('/settings/company')

  return (
    <div className="space-y-6">
      <SettingsHeader
        title={<T>Appearance</T>}
        description={<T>Choose how the app looks. System follows your device’s preference.</T>}
      />
      <SettingsCard title={<T>Theme</T>} description={<T>Applies to this device only.</T>}>
        <ThemeToggleRadioGroup />
      </SettingsCard>
    </div>
  )
}
