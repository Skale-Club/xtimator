import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getBranding } from '@/lib/platform-config'
import { getRequestTranslator } from '@/lib/i18n/request-locale'
import { LoginForm } from './login-form'

export async function generateMetadata() {
  const { t } = await getRequestTranslator()
  return { title: t('Sign in') }
}

export default async function LoginPage() {
  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()
  if (data?.claims) {
    redirect('/dashboard')
  }

  const branding = await getBranding()

  return <LoginForm appName={branding.appName} logoUrl={branding.logoUrl} />
}
