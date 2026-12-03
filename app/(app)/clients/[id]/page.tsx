import { redirect, notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getClientById, getClientProjects } from '@/lib/queries/clients'
import { getEstimateListStatuses, withEstimateStatus } from '@/lib/queries/estimate-list-status'
import { ClientDetailView } from '@/components/clients/client-detail-view'

export default async function ClientDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params

  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const claims = claimsData?.claims ?? null

  if (!claims) redirect('/?auth=login')

  const { data: company } = await supabase
    .from('companies')
    .select('id, currency_code')
    .eq('user_id', claims.sub)
    .single()

  if (!company) redirect('/onboarding')

  const client = await getClientById(supabase, id)
  if (!client) notFound()

  const [listedProjects, estimateStatuses] = await Promise.all([
    getClientProjects(supabase, id),
    getEstimateListStatuses(supabase, company.id),
  ])
  const projects = withEstimateStatus(listedProjects, estimateStatuses)

  const currencyCode = (company.currency_code as string) ?? 'USD'
  return <ClientDetailView key={client.id} client={client} projects={projects} currencyCode={currencyCode} />
}
