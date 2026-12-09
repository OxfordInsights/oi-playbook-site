# OI Playbook public site – plan

## Goal
A public, OI-branded website for the Oxford Insights Playbook, in the style of
playbook.dxw.com. Staff keep writing in Outline (oxfordinsights.getoutline.com);
this site re-publishes the collection that Outline already shares publicly.
Target: live by Monday 1 February 2027 (Holly's playbook launch).

## Architecture
1. **Content source**: one Outline collection, shared publicly via a share link.
   The build calls Outline's unauthenticated public-share endpoints:
   - `POST /api/shares.info {id: shareId}` → `sharedTree` (navigation) + collection
   - `POST /api/documents.info {id, shareId}` → document markdown (`text`)
   No API key, no login. The site can only ever expose what Outline already
   exposes. Internal-only pages live in a separate, unshared collection.
2. **Build**: Node 22 script, two runtime dependencies (markdown-it,
   markdown-it-container). `scripts/fetch.mjs` → `.cache/`, `scripts/build.mjs`
   → `dist/` (plain HTML, CSS, a little JS). Images/attachments are downloaded
   at build time (Outline's signed URLs expire after an hour). SVG excluded.
3. **Hosting**: GitHub Pages from the OxfordInsights GitHub org (free plan,
   public repo). Custom domain `playbook.oxfordinsights.com` via a CNAME on
   GoDaddy. HTTPS enforced by Pages.
4. **Refresh**: GitHub Actions cron hourly (matching dxw's "up to an hour")
   plus manual trigger. A failed or short fetch never deploys.
5. **No new paid accounts**: GitHub Free, Pages, Actions (free for public
   repos), Dependabot, CodeQL, secret scanning are all free on public repos.

## Security and continuous patching
- No server, no database, no secrets: attack surface is the GitHub org, the
  CI pipeline, build-time dependencies and DNS.
- Content hardening: markdown raw HTML off; link schemes allow-listed;
  mentions and unpublished internal links rendered as text; search results
  built with textContent; strict CSP meta (`'self'` only, no inline script).
- Dependencies: two runtime deps, lockfile, `npm ci --ignore-scripts`,
  `npm audit signatures`, Dependabot weekly (npm + github-actions), security
  updates on, patch/minor auto-merge once CI passes.
- CI: actions pinned to commit SHAs, `permissions:` least privilege per job,
  deploy job only on main, environment protection on `github-pages`.
- GitHub settings: 2FA required (done), branch protection on main, secret
  scanning + push protection, CodeQL default setup, private vulnerability
  reporting, verified custom domain (prevents subdomain takeover).
- Runbook in SECURITY.md: who gets alerts (Richard), weekly Dependabot
  review, quarterly settings check, how to take the site down.

## Pages
- Home: collection name + description, cards per top-level section.
- Content page: breadcrumbs, title, last updated, "On this page" (3+ h2s),
  body, "In this section" child list, "Edit this page in Outline", prev/next.
- Search page: client-side over a JSON index.
- 404.
Mockups: https://claude.ai/artifact/6xg85PKkfYQQtFfW714vKB

## Open client questions (for Richard/Holly)
- Public or staff-only? (Plan assumes public, like dxw.)
- Domain: playbook.oxfordinsights.com?
- Search engines: index or not at launch? (Default: noindex until sign-off.)
- Logo file from the brand guidelines (Maira).
- Content licence line (dxw use CC BY-NC 4.0).

## Team and ways of working
- Advisor (Fable): architecture and security review at start and before release.
- Back office: fetch, build, CI/CD, dependency and security automation.
- UX: theme to the agreed mockups, accessibility (WCAG 2.2 AA), responsive.
- QA: mock Outline server + fixtures, unit tests, XSS/sanitisation tests,
  rendering checks (Playwright screenshots, axe), CI test job.
- Small increments, each with tests; every change reviewed by a second agent
  (pairing: author + QA reviewer) before merge.
