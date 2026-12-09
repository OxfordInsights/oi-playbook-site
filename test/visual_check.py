"""Serve a built dist/ and check it in Chromium (Playwright for Python).

Usage: python3 test/visual_check.py [dist_dir]   (default test-results/site)

- screenshots home, a content page and search?q=project at 1440 and 390 px into test-results/
- fails on console errors, page errors, failed requests, CSP violations
- checks no horizontal overflow, search results appear, mobile menu works
"""
import functools
import http.server
import json
import pathlib
import socketserver
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "test-results" / "site").resolve()
OUT = ROOT / "test-results"
OUT.mkdir(exist_ok=True)

# Known issue (reported separately): every page links /assets/favicon.png, which is not shipped.
KNOWN = {"/assets/favicon.png": "favicon missing"}


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


handler = functools.partial(Handler, directory=str(DIST))
server = Server(("127.0.0.1", 0), handler)
port = server.server_address[1]
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{port}"

PAGES = {
    "home": "/",
    "section": "/sample-playbook/",
    "empty-section": "/tools/",
    "content": "/sample-playbook/how-we-deliver/project-lifecycle/",
    "search": "/search/?q=project",
}
WIDTHS = {"desktop": 1440, "mobile": 390}

failures, warnings = [], []


def run():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for wname, width in WIDTHS.items():
            ctx = browser.new_context(viewport={"width": width, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            events = []
            page.on("console", lambda m: events.append(("console." + m.type, m.text, m.location.get("url", "")))
                    if m.type in ("error", "warning") else None)
            page.on("pageerror", lambda e: events.append(("pageerror", str(e), "")))
            page.on("requestfailed", lambda r: events.append(("requestfailed", r.url + " " + str(r.failure), r.url)))
            page.on("response", lambda r: events.append(("http" + str(r.status), r.url, r.url)) if r.status >= 400 else None)
            # CSP violations surface in the console in Chromium, but also capture them directly.
            page.add_init_script("""
              window.__csp = [];
              document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
            """)
            for name, path in PAGES.items():
                events.clear()
                page.goto(BASE + path, wait_until="networkidle")
                if name == "search":
                    page.wait_for_selector("#search-results li", timeout=5000)
                page.screenshot(path=str(OUT / f"{name}-{width}.png"), full_page=True)
                csp = page.evaluate("window.__csp")
                for ev in events:
                    kind, text, url = ev
                    if any(url.endswith(k) or k in text for k in KNOWN):
                        warnings.append(f"[{wname} {name}] {KNOWN[[k for k in KNOWN if k in text or url.endswith(k)][0]]}: {kind}")
                    else:
                        failures.append(f"[{wname} {name}] {kind}: {text}")
                for v in csp:
                    failures.append(f"[{wname} {name}] CSP violation: {v}")
                overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                if overflow > 0:
                    failures.append(f"[{wname} {name}] horizontal overflow of {overflow}px")
                if page.locator("h1").count() != 1:
                    failures.append(f"[{wname} {name}] expected exactly one h1, found {page.locator('h1').count()}")
                # fonts actually loaded from self
                fonts = page.evaluate("[...document.fonts].filter(f => f.status === 'loaded').map(f => f.family + ' ' + f.weight)")
                if not fonts:
                    failures.append(f"[{wname} {name}] no web font loaded")
                if name == "home" and page.locator(".cards > li.card").count() != 3:
                    failures.append(f"[{wname} home] expected 3 section cards, found {page.locator('.cards > li.card').count()}")
                if name == "empty-section" and "being written" not in page.inner_text("main"):
                    failures.append(f"[{wname} empty-section] placeholder text missing")
                if name == "content":
                    imgs = page.evaluate("[...document.images].map(i => [i.src, i.complete, i.naturalWidth])")
                    for src, complete, nw in imgs:
                        if not complete or nw == 0:
                            failures.append(f"[{wname} {name}] image not rendered: {src}")
                    if not imgs:
                        failures.append(f"[{wname} {name}] no images on content page")
                    if page.locator(".notice").count() < 4:
                        failures.append(f"[{wname} {name}] notices missing")
                if name == "search":
                    n = page.locator("#search-results li").count()
                    status = page.inner_text("#search-status")
                    if n < 1 or "result" not in status:
                        failures.append(f"[{wname} search] expected results, got {n}: {status!r}")
                    # navigate via first result
                    page.locator("#search-results li a").first.click()
                    page.wait_for_load_state("networkidle")
                    if page.locator("h1").count() != 1:
                        failures.append(f"[{wname} search] result link did not load a page")

            # Headless Chromium does not fetch favicons, so check the declared icon explicitly.
            icon = page.evaluate("document.querySelector('link[rel=icon]')?.href")
            if icon:
                status = ctx.request.get(icon).status
                if status >= 400:
                    warnings.append(f"[{wname}] favicon missing: {icon} -> HTTP {status}")
            # search via the form on a content page
            page.goto(BASE + "/sample-playbook/how-we-deliver/", wait_until="networkidle")
            if width <= 900:
                btn = page.locator(".menu-button")
                if not btn.is_visible():
                    failures.append("[mobile] menu button not visible")
                else:
                    btn.click()
                    if btn.get_attribute("aria-expanded") != "true":
                        failures.append("[mobile] menu button did not expand")
                    page.screenshot(path=str(OUT / f"menu-open-{width}.png"))
            else:
                if page.locator(".menu-button").is_visible():
                    failures.append("[desktop] menu button should be hidden")
                page.fill("#q", "lifecycle")
                page.press("#q", "Enter")
                page.wait_for_selector("#search-results li", timeout=5000)
            # 404 page via a missing path (python server returns its own 404, so open file directly)
            page.goto(BASE + "/404.html", wait_until="networkidle")
            page.screenshot(path=str(OUT / f"404-{width}.png"))
            ctx.close()
        browser.close()


try:
    run()
finally:
    server.shutdown()

for w in warnings:
    print("KNOWN ISSUE", w)
if failures:
    print("\nFAILURES:")
    for f in sorted(set(failures)):
        print(" -", f)
    sys.exit(1)
print(f"visual check passed; screenshots in {OUT}")
