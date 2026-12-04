# Publish and maintain Xtimator Documentation

The public site lives with the Xtimator source in GitHub. VitePress builds the Markdown in [the public guides](documentation/guides/) into static pages with local search. Cloudflare Pages serves the build at `https://docs.xtimator.com`. The application links to the site in the landing page footer and at the bottom of **Settings → Account**.

## For each release

1. Review the release scope and add an entry to [What’s new](documentation/guides/updates.md) for changes that affect the product. Explain what customers can do or will see, and link to the affected guides.
2. Update the guides themselves where the instructions, availability, or outcomes have changed. Verify wording against the release candidate. Keep internal operations, account details, and unreleased feature plans out of the public site.
3. Run `npm ci` and `npm run build` from the documentation package. Preview the site with `npm run preview` and check the changed pages, links and search.
4. Once hosting is enabled, the production workflow checks the release notes against the last documented commit and builds the site from the candidate SHA. After the app rollout and Inngest sync are verified, it uploads that build and checks that the public site serves the matching SHA. A failed publication makes the release workflow fail. If the app already rolled out, retry publication from the current main release and verify the site before closing the release.
5. Record updated guides, release notes, and publication verification in the Journal. Changes confined to engineering files such as tests and developer docs can leave the public notes alone.

## First publication

1. Create a **Direct Upload** Cloudflare Pages project with `main` as the production branch.
2. Use a checkout containing the reviewed public guides. Build the documentation with `DOCUMENTATION_URL=https://docs.xtimator.com` and `DEPLOY_SHA` set to the full commit hash of the live app version described by the guides. Upload the generated `.vitepress/dist` directory with Wrangler Pages or the Cloudflare dashboard.
3. Add the subdomain in the Pages project's **Custom domains** settings and complete DNS and TLS setup. Verify the homepage and a linked article on the approved HTTPS origin.
4. Set the GitHub Actions variables `DOCUMENTATION_URL` (the public HTTPS origin), `DOCUMENTATION_PAGES_PROJECT` and `CLOUDFLARE_ACCOUNT_ID`. Store the account-scoped Pages deployment token as the GitHub Actions secret `DOCUMENTATION_CLOUDFLARE_TOKEN`. The next production build enables the two app links.
5. Verify both entry points and confirm that `/release.json` on the documentation site matches the verified app commit.

For local app integration, set `NEXT_PUBLIC_DOCUMENTATION_URL` to the preview URL before starting Next.js.
