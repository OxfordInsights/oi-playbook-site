# Security

## What this site is

A static website. A GitHub Actions job reads a publicly shared Outline collection once an hour, builds plain HTML, CSS and a little JavaScript, and publishes it on GitHub Pages at playbook.oxfordinsights.com. There is no server, no database, no login, no forms and no stored secrets. The build calls Outline's public share endpoints, which need no API key.

## Threat model

**What is exposed.** Everything in the shared Outline collection is public, on this site and on Outline's own share page, which stays public as long as the share exists. The repository is public too: code, workflows and history can be read by anyone.

**Publishing boundary.** Whoever can add or edit pages in the shared Outline collection can publish to the internet, within about an hour. There is no review step between Outline and the site. Keep the set of people who can edit that collection small, and keep anything internal in a collection that is not shared.

**Publish and unpublish lag.** Changes appear within about an hour (hourly schedule plus Pages caching of up to 10 minutes). The same lag applies to removal. Copies held by search engines, caches or visitors are outside our control.

**What an attacker could try, and what limits it.**

| Route | Limit |
|---|---|
| Hostile content in Outline | Raw HTML is switched off; links are limited to safe schemes; SVG is never published; media is checked by file signature and size; strict CSP (own origin only, no inline script). |
| Compromised dependency | Two runtime packages plus one font package, lockfile, `npm ci --ignore-scripts`, `npm audit signatures`, Dependabot with a 7-day cooldown, patch and minor updates merged only after CI passes. |
| Compromised workflow or action | All permissions off by default and granted per job; third-party actions pinned to commit SHAs; deploy only from `main`, through the `github-pages` environment; PR code never runs with write access (`pull_request`, not `pull_request_target`, for CI). |
| Account takeover (GitHub, GoDaddy, Outline) | 2FA required on all three. This is the largest remaining risk. |
| Subdomain takeover | Verify the domain at organisation level in GitHub before pointing DNS at Pages. |
| Share revoked | Fails closed: the next build deploys a holding page and the run fails so owners are emailed. |
| Page count collapses | Builds that drop more than 30% of pages against the live site do not deploy unless forced. |

## Alerts

Failed workflow runs, Dependabot alerts, secret-scanning alerts and CodeQL alerts go to the repository owners:

- Richard Stirling
- Second owner: TBC (name and email to be added before go-live)

At least two people must be able to act on an alert. A daily staleness check fails if the live site has not been rebuilt for 26 hours, which catches GitHub disabling the schedule after 60 days of repository inactivity.

## Taking the site down

1. **Normal:** in Outline, unshare the collection (or delete its share link). Within the hour its section is gone; if every share is gone, the site is replaced by a holding page, with no content, media or search index. The workflow run then fails on purpose, so that an email goes out. Re-sharing restores the site at the next run. If a share link is recreated, it has a new ID: update `shares` in `site.config.json`.

   **One collection only:** unsharing a single collection removes its section within the hour. The other sections stay. The run then fails on purpose, naming the share, so that an email goes out. A share that is merely deleted from `site.config.json` is a config change, not a takedown: it needs the Deploy workflow run by hand with `allow_shrink` ticked.
2. **Emergency:** in the GitHub repository, go to Settings, Pages, and unpublish the site (or disable Pages). This is immediate for the origin; allow for CDN caching of a few minutes. Then unshare in Outline so the next hourly run does not republish.

## Routines

| When | What |
|---|---|
| Weekly | Review Dependabot PRs and alerts; check that the last runs of Deploy and Staleness are green. |
| Quarterly | Check repository and organisation settings against the checklist below; confirm GoDaddy 2FA and who has access to the account; confirm the domain is still verified; check who can edit the shared Outline collection. |
| Annually | Bump Node to the current LTS (in `package.json` engines and the workflows); review the second alert owner; re-read this file. |

## GitHub settings checklist

- [ ] 2FA required for the organisation
- [ ] Domain `oxfordinsights.com` verified at organisation level, before the CNAME is created
- [ ] Pages source set to GitHub Actions; custom domain `playbook.oxfordinsights.com`; Enforce HTTPS on
- [ ] Ruleset on `main`: no force pushes or deletion, pull request required, required status check `test` (CI), 1 approving review for human PRs (Dependabot PRs may auto-merge once checks pass)
- [ ] Environment `github-pages`: deployment branches limited to `main`
- [ ] Actions: fork pull request workflows need approval from maintainers; default workflow token set to read-only; allow only GitHub-owned and pinned actions if the organisation policy permits
- [ ] Secret scanning and push protection on
- [ ] Dependabot alerts and security updates on
- [ ] CodeQL default setup on, languages JavaScript/TypeScript and Actions
- [ ] Private vulnerability reporting on

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: the Security tab of the repository, then "Report a vulnerability". Please do not open a public issue for security problems. If that is not available, email security@oxfordinsights.com (TBC: confirm this mailbox exists before go-live). We aim to acknowledge reports within three working days.
