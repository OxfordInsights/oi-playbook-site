// Markdown rendering for Outline content.
//
// Raw HTML is switched off, so nothing in Outline can inject markup or script
// into the site. Links are limited to a short list of safe schemes.

import MarkdownIt from "markdown-it";
import container from "markdown-it-container";

const NOTICE_TYPES = ["info", "warning", "tip", "success", "notice"];
// "./" and "../" pass here so that link_open can turn them into plain text.
const SAFE_LINK = /^(https?:|mailto:|tel:|media:|mention:|\/|#|\.\/|\.\.\/)/i;
// Names written by fetch.mjs (hash plus extension). No slashes or dot-dots.
const MEDIA_NAME = /^[A-Za-z0-9_-]{1,64}\.[a-z0-9]{2,5}$/;
const HEADING_ID_PREFIX = "h-";

export function slugify(text) {
  return String(text)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "") || "page";
}

export const escapeHtml = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/**
 * @param {object} opts
 * @param {(href: string) => string|null} opts.resolveInternal maps an Outline
 *   document link to a site path, or null if the page is not published.
 * @param {(name: string) => string} opts.mediaUrl maps a downloaded media file
 *   name to its public URL.
 */
export function createRenderer({ resolveInternal, mediaUrl }) {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: true, breaks: false });
  // Let every link through to the parser; link_open below swaps unsafe ones for
  // plain text, so a bad link never shows up as raw markdown.
  md.validateLink = () => true;
  const isSafeHref = (href) => SAFE_LINK.test(href.trim()) && !/^(javascript|vbscript|data|file):/i.test(href.trim());

  for (const type of NOTICE_TYPES) {
    md.use(container, type, {
      render(tokens, idx) {
        if (tokens[idx].nesting === 1) {
          const label = type === "warning" ? "Warning" : type === "tip" ? "Tip" : type === "success" ? "Done" : "Note";
          return `<div class="notice notice-${type}" role="note"><p class="notice-label">${label}</p>\n`;
        }
        return "</div>\n";
      },
    });
  }

  // ==highlight== becomes <mark>. A real inline rule, so it never touches
  // attributes, code or URLs.
  md.inline.ruler.before("emphasis", "mark", (state, silent) => {
    const { src, pos: start } = state;
    if (src.charCodeAt(start) !== 0x3d || src.charCodeAt(start + 1) !== 0x3d) return false;
    if (start > 0 && src.charCodeAt(start - 1) === 0x3d) return false; // part of a longer run of =
    if (src.charCodeAt(start + 2) === 0x3d || /^\s|^$/.test(src.charAt(start + 2))) return false;
    let end = src.indexOf("==", start + 2);
    while (end !== -1 && end - start - 2 <= 500 && (/\s/.test(src.charAt(end - 1)) || src.charCodeAt(end + 2) === 0x3d || src.charCodeAt(end - 1) === 0x3d)) {
      end = src.indexOf("==", end + 1);
    }
    if (end === -1 || end === start + 2 || end - start - 2 > 500) return false;
    if (!silent) {
      const oldMax = state.posMax;
      state.pos = start + 2;
      state.posMax = end;
      state.push("mark_open", "mark", 1);
      state.md.inline.tokenize(state);
      state.push("mark_close", "mark", -1);
      state.posMax = oldMax;
    }
    state.pos = end + 2; // silent mode must advance too
    return true;
  });

  // Outline's markdown export writes line breaks inside table cells as <br>.
  // That one tag is turned into a hard break; all other HTML stays off.
  md.inline.ruler.before("html_inline", "br_tag", (state, silent) => {
    const m = /^<br\s*\/?>/i.exec(state.src.slice(state.pos, state.pos + 8));
    if (!m) return false;
    if (!silent) state.push("hardbreak", "br", 0);
    state.pos += m[0].length;
    return true;
  });

  // Table alignment: markdown-it writes style="text-align:..." which the CSP
  // blocks. Swap it for a class (align-left, align-center, align-right).
  md.core.ruler.push("table-align", (state) => {
    for (const token of state.tokens) {
      if (token.type !== "th_open" && token.type !== "td_open") continue;
      const m = /^text-align:\s*(left|center|right)\s*;?$/.exec(token.attrGet("style") ?? "");
      token.attrs = (token.attrs ?? []).filter(([k]) => k !== "style");
      if (m) token.attrJoin("class", `align-${m[1]}`);
    }
  });

  // Task lists: "- [ ] item" and "- [x] item"
  md.core.ruler.after("inline", "task-lists", (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i++) {
      if (tokens[i].type !== "inline" || tokens[i - 2].type !== "list_item_open") continue;
      const first = tokens[i].children?.[0];
      const m = first?.type === "text" && /^\[([ xX])\]\s+/.exec(first.content);
      if (!m) continue;
      first.content = first.content.slice(m[0].length);
      const box = new state.Token("html_inline", "", 0);
      const done = m[1] !== " ";
      box.content = `<span class="task ${done ? "task-done" : ""}" aria-hidden="true">${done ? "✓" : ""}</span><span class="visually-hidden">${done ? "Done: " : "To do: "}</span>`;
      tokens[i].children.unshift(box);
      tokens[i - 2].attrJoin("class", "task-item");
    }
  });

  // Heading ids, collected per render into env.headings
  md.core.ruler.push("heading-ids", (state) => {
    // Same scheme as Outline: h-<slug>, then h-<slug>-1, h-<slug>-1-1 ... for repeats.
    const used = new Set(["main", "q", "toc-heading", "child-pages-heading", "search-status", "search-results"]);
    state.env.headings = [];
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "heading_open") continue;
      const text = tokens[i + 1].children.filter((t) => t.type === "text" || t.type === "code_inline").map((t) => t.content).join("");
      let id = HEADING_ID_PREFIX + slugify(text);
      while (used.has(id)) id += "-1";
      used.add(id);
      tokens[i].attrSet("id", id);
      const level = Number(tokens[i].tag.slice(1));
      // Empty headings (a stray "##" in Outline) stay out of "On this page".
      if ((level === 2 || level === 3) && text.trim()) state.env.headings.push({ id, text, level });
    }
  });

  const defaultLinkOpen = md.renderer.rules.link_open ?? ((t, i, o, e, s) => s.renderToken(t, i, o));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const href = token.attrGet("href") ?? "";
    if (href.startsWith("mention:")) {
      token.tag = "span";
      token.attrs = [["class", "mention"]];
      token.meta = { ...(token.meta || {}), mention: true };
      return self.renderToken(tokens, idx, options);
    }
    if (!isSafeHref(href)) {
      token.tag = "span";
      token.attrs = [["class", "unpublished-link"], ["title", "This link is not available"]];
      token.meta = { ...(token.meta || {}), mention: true };
      return self.renderToken(tokens, idx, options);
    }
    if (/^\.{1,2}\//.test(href) || (href.startsWith("media:") && !MEDIA_NAME.test(href.slice(6)))) {
      // Relative links cannot be resolved on this site: keep the text only.
      token.tag = "span";
      token.attrs = [["class", "unpublished-link"], ["title", "This link is not available"]];
      token.meta = { ...(token.meta || {}), mention: true };
      return self.renderToken(tokens, idx, options);
    }
    if (href.startsWith("media:")) {
      token.attrSet("href", mediaUrl(href.slice(6)));
      token.attrSet("download", "");
    } else if (/^https?:/i.test(href)) {
      token.attrSet("rel", "noopener noreferrer");
      token.attrJoin("class", "external");
    } else if (href.startsWith("/")) {
      const resolved = resolveInternal(href);
      if (resolved) {
        token.attrSet("href", resolved);
      } else {
        // Link to a page that is not public: keep the text, drop the link.
        token.tag = "span";
        token.attrs = [["class", "unpublished-link"], ["title", "This page is not published"]];
        token.meta = { ...(token.meta || {}), mention: true };
        return self.renderToken(tokens, idx, options);
      }
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };
  md.renderer.rules.link_close = (tokens, idx, options, env, self) => {
    // Find the matching open token to see whether it was turned into a span.
    let depth = 0;
    for (let i = idx - 1; i >= 0; i--) {
      if (tokens[i].type === "link_close") depth++;
      if (tokens[i].type === "link_open") {
        if (depth === 0) return tokens[i].meta?.mention ? "</span>" : "</a>";
        depth--;
      }
    }
    return "</a>";
  };

  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx];
    const src = token.attrGet("src") ?? "";
    if (!src.startsWith("media:") || !MEDIA_NAME.test(src.slice(6))) return ""; // only locally hosted images
    const alt = token.content || "";
    const title = token.attrGet("title");
    const caption = title && !/^\s*=/.test(title) ? title : "";
    const img = `<img src="${escapeHtml(mediaUrl(src.slice(6)))}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async">`;
    return caption ? `<figure>${img}<figcaption>${escapeHtml(caption)}</figcaption></figure>` : img;
  };

  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n';
  md.renderer.rules.table_close = () => "</table></div>\n";

  return {
    render(markdown) {
      const env = {};
      const html = md.render(markdown ?? "", env);
      return { html, headings: env.headings ?? [] };
    },
  };
}

export function htmlToText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
