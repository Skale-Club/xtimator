'use client'


import { T } from '@/components/i18n/t'
// Connect-to-Claude dialog (Phase 90 hotfix 2026-05-26):
// Replaces three stacked cards with a single "Connect to Claude" button that
// opens a modal containing tabs for each supported client (Claude Code,
// Claude.ai / Desktop, ChatGPT). Reduces scroll length on /settings/integrations/mcp
// and surfaces the connect flow as the primary action.

import { Plug } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { CopyButton } from './copy-button'

interface ConnectDialogProps {
  mcpUrl: string
  claudeCodeCmd: string
}

export function ConnectDialog({ mcpUrl, claudeCodeCmd }: ConnectDialogProps) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="lg" className="gap-2">
          <Plug className="h-4 w-4" />
          <T text={"Connect to Claude"} />
        </Button>
      </DialogTrigger>

      {/* grid-cols-[minmax(0,1fr)]: the dialog is a grid whose implicit column sized to
          the widest child (the nowrap tabs and the command <pre>), so on a phone the
          content ran past the dialog edge. max-h + scroll keeps the footer reachable. */}
      <DialogContent className="max-h-[90dvh] max-w-[calc(100%-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle><T text={"Connect Xtimator as a custom MCP connector"} /></DialogTitle>
          <DialogDescription>
            <T text={"Pick the client you want to connect from. All three use the same MCP endpoint and the same OAuth consent flow."} />
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="claude-code" className="mt-2">
          <TabsList className="grid h-auto w-full grid-cols-3">
            <TabsTrigger value="claude-code" className="min-h-9 whitespace-normal px-1.5 text-xs sm:text-sm"><T text={"Claude Code"} /></TabsTrigger>
            <TabsTrigger value="claude-ai" className="min-h-9 whitespace-normal px-1.5 text-xs sm:text-sm"><T text={"Claude.ai / Desktop"} /></TabsTrigger>
            <TabsTrigger value="chatgpt" className="min-h-9 whitespace-normal px-1.5 text-xs sm:text-sm"><T text={"ChatGPT"} /></TabsTrigger>
          </TabsList>

          {/* Claude Code (CLI) */}
          <TabsContent value="claude-code" className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">
              <T text={"Run this command in any terminal where the"} /> <code className="rounded bg-muted px-1 py-0.5">claude</code> <T text={"CLI is installed."} />
            </p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-muted px-3 py-2 text-sm">
                <code>{claudeCodeCmd}</code>
              </pre>
              <CopyButton value={claudeCodeCmd} label="Copy command" />
            </div>
            <p className="text-xs text-muted-foreground">
              <T text={"When you first run a tool, Claude Code will pop the consent screen. Authorize for the active company shown there."} />
            </p>
          </TabsContent>

          {/* Claude.ai / Claude Desktop */}
          <TabsContent value="claude-ai" className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">
              <T text={"Add Xtimator as a custom connector inside the Claude UI."} />
            </p>
            <ol className="ml-5 list-decimal space-y-1.5 text-sm">
              <li><T text={"Open"} /> <span className="font-medium"><T text={"Settings → Connectors → Add custom connector"} /></span></li>
              <li><T text={"Name:"} /> <code className="rounded bg-muted px-1 py-0.5">Xtimator</code></li>
              <li>
                <T text={"Remote MCP server URL:"} />
                <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-muted px-3 py-2 text-sm">
                    <code>{mcpUrl}</code>
                  </pre>
                  <CopyButton value={mcpUrl} label="Copy URL" />
                </div>
              </li>
              <li><T text={"Click"} /> <span className="font-medium"><T text={"Add"} /></span> <T text={"and authorize for the active company when prompted"} /></li>
            </ol>
          </TabsContent>

          {/* ChatGPT (Connectors) */}
          <TabsContent value="chatgpt" className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">
              <T text={"ChatGPT also supports remote MCP servers via custom connectors."} />
            </p>
            <ol className="ml-5 list-decimal space-y-1.5 text-sm">
              <li><T text={"Open"} /> <span className="font-medium"><T text={"Settings → Connectors → Add custom connector"} /></span></li>
              <li>
                <T text={"Server URL:"} />
                <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-muted px-3 py-2 text-sm">
                    <code>{mcpUrl}</code>
                  </pre>
                  <CopyButton value={mcpUrl} label="Copy URL" />
                </div>
              </li>
              <li><T text={"Authorize the connector when prompted"} /></li>
            </ol>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
