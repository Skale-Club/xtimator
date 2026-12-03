import { T } from '@/components/i18n/t'
import { notFound } from 'next/navigation'
import { getRequestTranslator } from '@/lib/i18n/request-locale'

export default async function Page() {
  if (process.env.NODE_ENV !== 'development') notFound()
  const { language } = await getRequestTranslator()
  return <h1 data-i18n-probe="second-page" data-request-language={language}><T>Settings</T></h1>
}
