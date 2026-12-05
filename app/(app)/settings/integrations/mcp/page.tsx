
import { T } from '@/components/i18n/t'
import { ChevronLeft } from 'lucide-react'
// Phase 90: MCP settings sub-page.
//
// Surface that lets the user add Xtimator as a custom MCP connector inside
// Claude Code, Claude.ai / Claude Desktop, and ChatGPT. The page is a pure
// server component: it resolves the canonical issuer URL (Phase 86) and the
// active company name (Phase 79) and renders static instructions plus copy
// buttons. No DB writes: all OAuth / consent state is managed by the
// /api/oauth/* endpoints (Phase 86) and triggered by the connector itself on
// first tool call.

import { redirect } from 'next/navigation'
import Link from 'next/link'

import { getActiveCompany } from '@/lib/queries/active-company'
import { hasPlanCapability } from '@/lib/billing/plan-features'
import { isDemoCompany } from '@/lib/demo/config'
import { resolveIssuer } from '@/lib/oauth/issuer'

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

import { CopyButton } from './copy-button'
import { ConnectDialog } from './connect-dialog'

export const metadata = { title: 'MCP Server | Integrations | Settings' }

export default async function McpSettingsPage() {
  const [company, issuer] = await Promise.all([
    getActiveCompany(),
    resolveIssuer(),
  ])

  // No active company → user has zero memberships. Send to onboarding (same
  // pattern the rest of the settings sub-pages use).
  if (!company) redirect('/onboarding')
  if (isDemoCompany(company.id)) redirect('/settings/company')

  if (!await hasPlanCapability(company.id, 'mcp').catch(() => false)) {
    return (
      <div className="space-y-3">
        <h1 className="text-2xl font-semibold"><T text="MCP Server" /></h1>
        <p className="text-sm text-muted-foreground"><T text="MCP is unavailable on your current plan." /></p>
        <Link href="/settings/billing" className="text-sm font-medium text-primary underline underline-offset-2">
          <T text="View billing" />
        </Link>
      </div>
    )
  }

  const mcpUrl = `${issuer}/api/mcp`
  const claudeCodeCmd = `claude mcp add xtimator ${mcpUrl}`

  return (
    <div className="space-y-6">
      <Link
        href="/settings/integrations"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
        <T text={"Integrations"} />
      </Link>
      <header className="flex flex-col gap-1">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight"><T text={"MCP Server"} /></h1>
          <Badge variant="secondary"><T text={"Beta"} /></Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          <T text={"Add Xtimator as a custom MCP connector in Claude to use"} />
          {' '}<code className="rounded bg-muted px-1 py-0.5 text-xs">list_estimates</code>,
          {' '}<code className="rounded bg-muted px-1 py-0.5 text-xs">get_estimate</code>,
          {' '}<code className="rounded bg-muted px-1 py-0.5 text-xs">list_clients</code>,
          {' '}<code className="rounded bg-muted px-1 py-0.5 text-xs">list_projects</code>,
          {' '}<code className="rounded bg-muted px-1 py-0.5 text-xs">create_estimate</code><T text={", and"} />
          {' '}<code className="rounded bg-muted px-1 py-0.5 text-xs">check_job_status</code>{' '}
          <T text={"from inside the chat."} />
        </p>
      </header>

      {/* Connect URL */}
      <Card variant="glass">
        <CardHeader>
          <CardTitle><T text={"Connect URL"} /></CardTitle>
          <CardDescription>
            <T text={"The remote MCP server endpoint. Paste this into any MCP-compatible client."} />
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-muted px-3 py-2 text-sm">
              <code>{mcpUrl}</code>
            </pre>
            <CopyButton value={mcpUrl} label="Copy URL" />
          </div>
        </CardContent>
      </Card>

      {/* How to connect: single button → dialog with per-client tabs */}
      <Card variant="glass">
        <CardHeader>
          <CardTitle><T text={"How to connect"} /></CardTitle>
          <CardDescription>
            <T text={"Pick the client you want to add Xtimator to. All clients use the same MCP endpoint and the same OAuth consent flow."} />
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ConnectDialog mcpUrl={mcpUrl} claudeCodeCmd={claudeCodeCmd} />
        </CardContent>
      </Card>

      {/* Available tools */}
      <Card variant="glass">
        <CardHeader>
          <CardTitle><T text={"Available tools"} /></CardTitle>
          <CardDescription>
            <T text={"Six tools are exposed today. Read tools carry"} />{' '}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">readOnlyHint</code> <T text={"so Claude.ai groups them under a single \"Always allow\" toggle."} />
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <h3 className="text-sm font-semibold"><T text={"Read-only (4)"} /></h3>
            <ul className="ml-5 mt-1 list-disc space-y-1 text-sm">
              <li><code>list_estimates</code> <T text={"— paginated list, optional filters"} /></li>
              <li><code>get_estimate</code> <T text={"— full estimate with sections + items"} /></li>
              <li><code>list_clients</code> <T text={"— name/email substring search supported"} /></li>
              <li><code>list_projects</code> <T text={"— paginated list, optional filters"} /></li>
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-semibold"><T text={"Write (2)"} /></h3>
            <ul className="ml-5 mt-1 list-disc space-y-1 text-sm">
              <li><code>create_estimate</code> <T text={"— async; returns"} /> <code>job_id</code></li>
              <li><code>check_job_status</code> <T text={"— poll"} /> <code>job_id</code> <T text={"until"} /> <code>status=complete</code></li>
            </ul>
          </div>
        </CardContent>
      </Card>

      {/* Permissions */}
      <Card variant="glass">
        <CardHeader>
          <CardTitle><T text={"Permissions"} /></CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            <T text={"When you connect, Claude asks you to authorize. The consent screen shows the active company (currently:"} />{' '}
            <span className="font-medium">{company.name}</span><T text={"). All MCP tool calls are scoped to that company."} />
          </p>
          <p className="text-muted-foreground">
            <T text={"You can revoke access any time from"} />{' '}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">/settings/integrations/mcp/revoke</code>{' '}
            <T text={"(coming soon)."} />
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
