import { NextResponse } from 'next/server'
import { resolveDigitalSignature } from '@/lib/features/company-features'
import { headers } from 'next/headers'
import { resolveClientIp } from '@/lib/http/client-ip'
import { requireServiceClient } from '@/lib/supabase/service'
import { demoGuardResponse } from '@/lib/demo/guard'
import { rateLimit } from '@/lib/ratelimit'
import { isSameSignerRetry } from '@/lib/estimates/signer-retry'
import { committedSigningResult } from '@/lib/estimates/signing-result'
import { loadSigningIdentity } from '@/lib/estimate/signing-identity'
import { loadChangeOrderSigningContract } from '@/lib/change-orders/load'
import { resolveEstimateNumber } from '@/lib/change-orders/contract'
import { notifyChangeOrderResponse } from '@/lib/change-orders/notify'
import {
  buildChangeOrderSnapshot,
  hashChangeOrderSnapshot,
  type ChangeOrderSnapshotSource,
  type ChangeOrderSnapshotSourceItem,
} from '@/lib/change-orders/snapshot'
import {
  sameInstant,
  validateSignatureData,
  validateSignerEmail,
} from '@/lib/change-orders/sign-validation'

/**
 * Public online signature of a change order. Mirrors
 * app/api/estimates/[id]/sign/route.ts: rate limit first, then body + field
 * validation, then the share-token lookup and committed-result recovery.
 * New signatures still require the demo and online-approval checks, reviewed
 * content and the atomic RPC. NO retry on a version conflict:
 * re-reading and re-signing would sign content the client never saw; the client
 * page reloads instead.
 *
 * SQLSTATEs from sign_change_order_atomic (20261117000001_change_orders.sql):
 * P0012 stale content version, P0013 not found, P0014 parent estimate no longer
 * the current accepted one, P0015 already responded.
 */

interface SignRequestBody {
  token: string
  signerName: string
  signerEmail?: string
  signatureData: string
  /** The change order's `updated_at` exactly as the public page rendered it. */
  contentVersion?: unknown
  contentFingerprint?: unknown
}

type SignChangeOrderRow = ChangeOrderSnapshotSource & {
  id: string
  company_id: string
  share_token: string
  client_response: string | null
  total: number
  updated_at: string
}

interface SignRpcResult {
  project_id: string
  company_id: string
  estimate_number: string | null
  client_name: string | null
  number: number
  title: string | null
}

const SIGN_RPC_CONFLICT = 'P0012'
const SIGN_RPC_NOT_FOUND = 'P0013'
const SIGN_RPC_CONTRACT_NOT_ACCEPTED = 'P0014'
const SIGN_RPC_ALREADY_RESPONDED = 'P0015'
const SIGN_RPC_DISABLED = 'P0027'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params

    // Throttle FIRST: unauthenticated, token-gated public write endpoint.
    const headersList = await headers()
    const ipAddress = resolveClientIp(headersList)
    const userAgent = headersList.get('user-agent') ?? null

    const rl = await rateLimit('signPerMinute', ipAddress ?? 'no-ip')
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many signing attempts', code: 'rate_limit:sign' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter ?? 60) } },
      )
    }

    let body: SignRequestBody
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const { token, signerName, signerEmail, signatureData, contentVersion, contentFingerprint } = body

    if (!token) return NextResponse.json({ error: 'Token required' }, { status: 400 })

    const trimmedName = typeof signerName === 'string' ? signerName.trim() : ''
    if (trimmedName.length < 1 || trimmedName.length > 200) {
      return NextResponse.json({ error: 'Signer name must be between 1 and 200 characters' }, { status: 400 })
    }

    const signerEmailValue = validateSignerEmail(signerEmail)
    if (signerEmailValue === undefined) {
      return NextResponse.json({ error: 'Invalid signer email' }, { status: 400 })
    }

    const signatureError = validateSignatureData(signatureData)
    if (signatureError) {
      return NextResponse.json({ error: signatureError }, { status: 400 })
    }

    const supabase = requireServiceClient()

    const { data: changeOrderData } = await supabase
      .from('change_orders')
      .select('*')
      .eq('id', id)
      .eq('share_token', token)
      .single()

    if (!changeOrderData) {
      return NextResponse.json({ error: 'Change order not found' }, { status: 404 })
    }
    const changeOrder = changeOrderData as unknown as SignChangeOrderRow

    // A draft has not been sent to the client: the UI hides Accept, this
    // refuses the call itself (before the RPC).
    if ((changeOrder as { status?: string | null }).status === 'draft') {
      return NextResponse.json({ error: 'This change order has not been sent yet' }, { status: 409 })
    }

    // A matching lost-reply retry retrieves the stored approval under the
    // current share token, even after online approval is turned off.
    const recoverCommittedSignature = async () => {
      const matches = await isSameSignerRetry(
        supabase, 'change_order_signatures', changeOrder.id, trimmedName, signerEmailValue, signatureData,
      )
      return matches
        ? NextResponse.json(await committedSigningResult(supabase, 'change_order', id, changeOrder.company_id, true))
        : null
    }
    if (changeOrder.client_response === 'accepted') {
      const committed = await recoverCommittedSignature()
      if (committed) return committed
    }

    const blocked = await demoGuardResponse({ companyId: changeOrder.company_id })
    if (blocked) return blocked

    const { data: company } = await supabase
      .from('companies')
      .select('digital_signature_allowed, digital_signature_enabled')
      .eq('id', changeOrder.company_id)
      .single()

    if (!resolveDigitalSignature(company).active) {
      return NextResponse.json({ error: 'Digital signature not enabled' }, { status: 403 })
    }

    // A distinct response must still report an answered change order instead
    // of a version conflict caused by the response changing updated_at.
    if (changeOrder.client_response) {
      return NextResponse.json({ error: 'already_responded' }, { status: 409 })
    }

    // The client must sign exactly the content they saw.
    if (!sameInstant(contentVersion, changeOrder.updated_at)) {
      return NextResponse.json({ error: 'change_order_updated' }, { status: 409 })
    }
    const expectedUpdatedAt = contentVersion as string
    if (typeof contentFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(contentFingerprint)) {
      return NextResponse.json({ error: 'change_order_updated' }, { status: 409 })
    }

    const { data: itemsData, error: itemsError } = await supabase
      .from('change_order_items')
      .select('*')
      .eq('change_order_id', changeOrder.id)
      .order('sort_order', { ascending: true })

    if (itemsError || !itemsData) {
      console.error('Change order snapshot content load error:', itemsError)
      return NextResponse.json({ error: 'Failed to load change order content for signing' }, { status: 500 })
    }

    let snapshotSha256: string
    let signedContent: ReturnType<typeof buildChangeOrderSnapshot>
    try {
      const { data: parent, error: parentError } = await supabase.from('estimates')
        .select('id, company_id, project_id, created_by_user_id, language, estimate_number, estimate_seq, version, responded_at')
        .eq('id', changeOrder.estimate_id).eq('company_id', changeOrder.company_id).single()
      if (parentError || !parent) throw new Error('Could not load the accepted estimate')
      const [identity, contract] = await Promise.all([
        loadSigningIdentity(supabase, parent),
        loadChangeOrderSigningContract(supabase, changeOrder.id),
      ])
      signedContent = buildChangeOrderSnapshot(changeOrder, itemsData as unknown as ChangeOrderSnapshotSourceItem[], {
        identity, contract, estimate: { number: resolveEstimateNumber(parent), acceptedAt: parent.responded_at },
      })
      snapshotSha256 = hashChangeOrderSnapshot(signedContent)
    } catch (snapshotError) {
      console.error('Change order snapshot build error:', snapshotError)
      return NextResponse.json({ error: 'Failed to build signature snapshot' }, { status: 500 })
    }
    if (snapshotSha256 !== contentFingerprint) {
      return NextResponse.json({ error: 'change_order_updated' }, { status: 409 })
    }

    const { data: rpcData, error: rpcError } = await supabase.rpc('sign_change_order_atomic', {
      p_change_order_id: changeOrder.id,
      p_share_token: token,
      p_expected_updated_at: expectedUpdatedAt,
      p_signer_name: trimmedName,
      p_signer_email: signerEmailValue,
      p_signature_data: signatureData,
      p_ip_address: ipAddress,
      p_user_agent: userAgent,
      p_signed_content: signedContent,
      p_signed_total: changeOrder.total,
      p_snapshot_sha256: snapshotSha256,
    })

    if (rpcError) {
      const code = (rpcError as { code?: string }).code
      if (code === SIGN_RPC_DISABLED) {
        return NextResponse.json({ error: 'Digital signature not enabled' }, { status: 403 })
      }
      if (code === SIGN_RPC_NOT_FOUND) {
        return NextResponse.json({ error: 'Change order not found' }, { status: 404 })
      }
      if (code === SIGN_RPC_ALREADY_RESPONDED) {
        return (await recoverCommittedSignature())
          ?? NextResponse.json({ error: 'already_responded' }, { status: 409 })
      }
      if (code === SIGN_RPC_CONFLICT) {
        return NextResponse.json({ error: 'change_order_updated' }, { status: 409 })
      }
      if (code === SIGN_RPC_CONTRACT_NOT_ACCEPTED) {
        return NextResponse.json({ error: 'contract_not_accepted' }, { status: 409 })
      }
      console.error('Change order sign RPC error:', code)
      return NextResponse.json({ error: 'Failed to save signature' }, { status: 500 })
    }

    // A signature IS approval: notify the owner, best-effort (the signature and
    // the project total already committed atomically inside the RPC).
    try {
      const result = rpcData as SignRpcResult
      await notifyChangeOrderResponse(
        {
          id: changeOrder.id,
          number: result.number,
          title: result.title,
          project_id: result.project_id,
          company_id: result.company_id,
          estimate_number: result.estimate_number,
          client_name: result.client_name,
        },
        'accepted',
      )
    } catch (notifyError) {
      console.warn('[change-order sign] notifyChangeOrderResponse failed:', notifyError)
    }

    return NextResponse.json(await committedSigningResult(supabase, 'change_order', id, changeOrder.company_id))
  } catch (error) {
    console.error('Change order sign endpoint error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
