import type { SupabaseClient } from '@supabase/supabase-js'

export interface Recording {
  id: string
  project_id: string
  company_id: string
  storage_path: string | null
  duration_seconds: number | null
  transcript: string | null
  created_at: string
}

export async function getProjectRecordings(
  supabase: SupabaseClient,
  projectId: string,
  companyId?: string
): Promise<Recording[]> {
  let query = supabase
    .from('recordings')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })

  if (companyId) query = query.eq('company_id', companyId)
  const { data, error } = await query
  if (companyId && error) throw new Error('Could not read estimate recordings', { cause: error })
  return (data ?? []) as Recording[]
}
