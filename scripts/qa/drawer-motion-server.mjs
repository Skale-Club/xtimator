import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import { viteConfig } from '../../ui-explorer/config.mjs'

// Reuse the Explorer's isolated real-component runtime; no Next.js services,
// credentials, Inngest worker or paid providers are started for gesture checks.
const chatFixture = {
  name: 'drawer-chat-fixture', enforce: 'pre',
  resolveId(id) { if (id.replaceAll('\\', '/').match(/(?:@|.*)\/lib\/actions\/chat(?:\.ts)?$/)) return '\0drawer-chat-actions' },
  load(id) {
    if (id !== '\0drawer-chat-actions') return
    const source = readFileSync(new URL('../../lib/actions/chat.ts', import.meta.url), 'utf8')
    return [...source.matchAll(/^export\s+(?:async\s+)?function\s+(\w+)/gm)].map(([, name]) =>
      `export const ${name}=async()=>${name === 'listChatConversations' ? '[]' : 'null'};`,
    ).join('\n')
  },
}
const config = viteConfig()
config.plugins.unshift(chatFixture)
const server = await createServer({ ...config, server: { host: '127.0.0.1', port: 5193, strictPort: true, watch: { ignored: ['**/.worktrees/**', '**/.local/**'] } } })
await server.listen()
console.log('Drawer motion fixture: http://127.0.0.1:5193/ui-explorer/drawer-motion.html')
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await server.close(); process.exit(0) })
