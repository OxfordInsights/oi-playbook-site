import { escapeHtml as e } from "./markdown.mjs";

// Content Security Policy: everything comes from this site. No inline script,
// no third-party scripts, fonts or trackers. GitHub Pages cannot set response
// headers, so the policy is sent as a meta tag. (frame-ancestors cannot be set
// this way; the pages have no forms or actions worth clickjacking.)
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "upgrade-insecure-requests",
].join("; ");

export function layout({ config, u, title, description, nav, body, canonicalPath, scripts = [], noindex = false, isHome = false }) {
  const fullTitle = isHome ? config.siteTitle : `${title} – ${config.siteTitle}`;
  const robots = !config.allowIndexing || noindex ? '<meta name="robots" content="noindex, nofollow">' : "";
  const footerLinks = (config.footerLinks ?? [])
    .map((l) => `<li><a href="${e(l.href)}" rel="noopener noreferrer">${e(l.text)}</a></li>`)
    .join("");
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
${robots}
<title>${e(fullTitle)}</title>
<meta name="description" content="${e(description)}">
<link rel="canonical" href="${e(config.siteUrl + canonicalPath)}">
<link rel="preload" href="${e(u("/assets/fonts/source-sans-3-latin-400-normal.woff2"))}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${e(u("/assets/site.css"))}">
<link rel="icon" href="${e(u("/assets/favicon.png"))}">
<meta name="theme-color" content="#001230">
</head>
<body>
<a class="skip-link" href="#main">Skip to main content</a>
<div class="layout">
<aside class="sidebar">
  <div class="sidebar-top">
    <a class="brand" href="${e(u("/"))}">
      <span class="brand-org">${e(config.organisation)}</span>
      <span class="brand-name">Playbook</span>
    </a>
    <button class="menu-button" type="button" aria-expanded="false" aria-controls="site-nav" hidden>Menu</button>
  </div>
  <div class="sidebar-body" id="site-nav">
    <form class="search-form" role="search" action="${e(u("/search/"))}" method="get">
      <label class="visually-hidden" for="q">Search the playbook</label>
      <input id="q" name="q" type="search" placeholder="Search the playbook" autocomplete="off">
      <button type="submit">Search</button>
    </form>
    <nav class="site-nav" aria-label="Playbook">
      ${nav}
    </nav>
  </div>
</aside>
<div class="content">
  <main id="main" tabindex="-1">
    ${body}
  </main>
  <footer class="site-footer">
    <p>${e(config.licenceText)}</p>
    ${footerLinks ? `<ul>${footerLinks}</ul>` : ""}
  </footer>
</div>
</div>
<script src="${e(u("/assets/site.js"))}" defer></script>
${scripts.map((s) => `<script src="${e(u(`/assets/${s}`))}" defer></script>`).join("\n")}
</body>
</html>
`;
}
