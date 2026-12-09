// Markdown rendering for Outline content.
//
// Raw HTML is switched off, so nothing in Outline can inject markup or script
// into the site. Links are limited to a short list of safe schemes.

import MarkdownIt from "markdown-it";
import container from "markdown-it-container";

const NOTICE_TYPES = ["info", "warning", "tip", "success", "notice"];
const SAFE_LINK = /^(https?:|mailto:|tel:|media:|mention:|\/|#|\.\/|\.\.\/)/i;

export function slugify(text) {
  return String(text)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "page";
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
  md.validateLink = (url) => SAFE_LINK.test(url.trim()) && !/^(javascript|vbscript|data|file):/i.test(url.trim());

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
    const used = new Map();
    state.env.headings = [];
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "heading_open") continue;
      const text = tokens[i + 1].children.filter((t) => t.type === "text" || t.type === "code_inline").map((t) => t.content).join("");
      let id = slugify(text);
      const n = used.get(id) ?? 0;
      used.set(id, n + 1);
      if (n) id = `${id}-${n}`;
      tokens[i].attrSet("id", id);
      const level = Number(tokens[i].tag.slice(1));
      if (level === 2 || level === 3) state.env.headings.push({ id, text, level });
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
    if (!src.startsWith("media:")) return ""; // only locally hosted images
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
      // Outline writes highlights as ==text==; render them as <mark>.
      // Code is left alone.
      const html = md
        .render(markdown ?? "", env)
        .split(/(<pre[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>)/)
        .map((part, i) => (i % 2 ? part : part.replace(/==([^=\n<>]{1,200})==/g, "<mark>$1</mark>")))
        .join("");
      return { html, headings: env.headings ?? [] };
    },
  };
}

export function htmlToText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
