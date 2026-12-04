import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'vitepress'

const appUrl = 'https://xtimator.com'
const documentationUrl = process.env.DOCUMENTATION_URL?.trim()

export default defineConfig({
  lang: 'en-US',
  title: 'Xtimator Documentation',
  titleTemplate: ':title | Xtimator',
  description: 'Learn how to create, review, and send estimates with Xtimator.',
  cleanUrls: true,
  srcDir: 'guides',
  head: [['link', { rel: 'icon', href: `${appUrl}/icons/logo.png` }]],
  sitemap: documentationUrl ? { hostname: documentationUrl } : undefined,
  transformPageData(page) {
    if (!documentationUrl || page.relativePath === '404.md') return
    const path = page.relativePath.replace(/^index\.md$/, '').replace(/\.md$/, '')
    page.frontmatter.head ??= []
    page.frontmatter.head.push(['link', { rel: 'canonical', href: new URL(path, documentationUrl).href }])
  },
  async buildEnd(site) {
    const commit = process.env.DEPLOY_SHA
    if (!commit) return
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('DEPLOY_SHA must be a full Git commit SHA.')
    await writeFile(join(site.outDir, 'release.json'), `${JSON.stringify({ commit })}\n`)
  },
  themeConfig: {
    logo: { src: `${appUrl}/icons/logo.png`, alt: 'Xtimator' },
    nav: [{ text: 'Open Xtimator', link: appUrl }],
    sidebar: [
      {
        text: 'Guides',
        items: [
          { text: 'Getting started', link: '/getting-started' },
          { text: 'Create and review an estimate', link: '/create-estimate' },
          { text: 'Share an estimate', link: '/share-estimate' },
          { text: 'Set up your company', link: '/company-settings' },
        ],
      },
      { text: 'Product updates', items: [{ text: 'What’s new', link: '/updates' }] },
    ],
    search: { provider: 'local' },
  },
})
