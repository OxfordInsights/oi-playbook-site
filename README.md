# Oxford Insights Playbook site

A static site generator. It republishes a publicly shared Outline collection as the Oxford Insights Playbook, at https://playbook.oxfordinsights.com, hosted on GitHub Pages. Staff keep writing in Outline. Every hour a GitHub Actions job fetches the collection, builds the site and deploys it. See `PLAN.md` for the design and `SECURITY.md` for the threat model and runbook.

## Run it locally

CI and `engines` use Node 24. The code also runs on Node 22 for local work (npm prints an engines warning).

```sh
npm ci --ignore-scripts
npm test                  # unit, end-to-end and security tests, against a mock Outline
```

Build from a real share:

```sh
OUTLINE_SHARE_ID=<share id>[,<share id>...] npm start     # fetch, then build into dist/
npm run preview                           # http://127.0.0.1:4173
```

Build from the mock Outline server (no network):

```sh
npm run test:mock                         # prints the mock's address
OUTLINE_BASE_URL=http://127.0.0.1:<port> OUTLINE_ALLOW_HTTP=1 \
OUTLINE_SHARE_ID=pbk-sample-share npm start
```

`OUTLINE_ALLOW_HTTP=1` is for local test servers only.

## Configuration

`site.config.json` holds the settings. Environment variables override it.

| Setting | Env override | Meaning |
|---|---|---|
| `siteTitle`, `organisation`, `footerLinks`, `licenceText` | | Text on every page |
| `siteUrl` | `SITE_URL` | Public address, used for canonical links, sitemap and reading the previous build |
| `outlineBaseUrl` | `OUTLINE_BASE_URL` | The Outline workspace (https) |
| `shares` | `OUTLINE_SHARE_ID` | List of `{ "id", "slug"? }`, one per public collection share, in display order. Each becomes a top-level section at `/<slug>/` (slug defaults to the collection name). The env var takes one id or a comma-separated list and replaces the file's list (for tests). |
| `intro` | | One line under the site title on the home page |
| `minPages` | `MIN_PAGES` | Fewer pages than this and nothing is published |
| `allowIndexing` | | `false` adds noindex and a blocking robots.txt; `true` adds a sitemap |

Other environment variables used by the scripts:

| Variable | Used by | Meaning |
|---|---|---|
| `BASE_PATH` | build, preview | Prefix for every link, for hosting under a sub-path |
| `ALLOW_SHRINK=1` | build | Allow the page count to fall by more than 30% against the live site |
| `FORCE_DEPLOY=1` | build | Deploy even if content is unchanged (the workflow sets this for pushes and manual runs) |
| `PREVIOUS_SITE_URL` | build | Read `build-info.json` and `paths.json` from here instead of `siteUrl`. Outside GitHub Actions the previous build is not read unless this is set. |
| `PORT` | preview | Port for `npm run preview` (default 4173) |

## What the build does

- **Fetch** (`scripts/fetch.mjs`): reads every share, downloads images and attachments (https only, size capped, file type checked by content), writes `.cache/`. If Outline says the share is gone (404 `not_found`, or 403 `authorization_error`) that share is dropped from the site (and, with the shrink guard, needs `ALLOW_SHRINK` to deploy). If every share is gone it writes a "withdrawn" state and the build makes the holding site. Any other error on any share stops the run and the live site is left alone.
- **Build** (`scripts/build.mjs`): writes `dist/`. Builds in `dist.tmp` and renames on success. Pages live at title-based paths. `/d/<urlId>/` always redirects to a document's current path, and when a title changes the old path redirects to the new one (using `paths.json` from the live site, so nothing is committed). Also publishes `build-info.json` and `paths.json`.
- **Guards**: the build fails, and nothing deploys, if the page count falls by more than 30% against the live site. Scheduled runs skip the deploy if the content hash is unchanged, but still deploy at least every 12 hours.

## Deployment

`.github/workflows/deploy.yml` runs hourly (minute 17), on pushes to `main`, and manually (with an `allow_shrink` option). If the share has been revoked, the holding site is deployed and then the run fails on purpose, so that owners are emailed. `staleness.yml` fails if the live site is more than 26 hours old. `ci.yml` runs the tests on pull requests.

Actions are pinned to full commit SHAs (version in the comment). Dependabot proposes updates weekly.

## Go-live steps

1. Create the public repository `OxfordInsights/oi-playbook-site` and push this code.
2. Settings, Pages: set Source to **GitHub Actions**.
3. Verify `oxfordinsights.com` at organisation level (Organisation settings, Pages, Add a domain). Do this before the DNS record, to prevent subdomain takeover.
4. In GoDaddy, add a CNAME record: `playbook` pointing to `oxfordinsights.github.io`.
5. Settings, Pages: set the custom domain to `playbook.oxfordinsights.com` once DNS resolves, then tick **Enforce HTTPS**. The site does not write a `CNAME` file: with Actions deployment the custom domain is held in the repository settings.
6. In Outline, share each collection publicly and copy the share ID from its link (`/s/<share id>`). List them in `shares` in `site.config.json`, in the order they should appear.
7. Apply the settings in the SECURITY.md checklist (ruleset on `main`, required checks, secret scanning, CodeQL, vulnerability reporting).
8. Run the Deploy workflow manually. Check the site, then set `allowIndexing` to `true` when ready for search engines.
9. Settings, Secrets and variables, Actions, Variables: add `PLAYBOOK_LIVE` = `true`. Until then, pushes and the hourly schedule do not build (manual runs still do), and the staleness check is off.

Until the custom domain is live, set `SITE_URL` (or `siteUrl`) to the `github.io` address so that canonical links and the previous-build check point to the right place.
