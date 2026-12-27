// reply-links.ts: make the web addresses in rendered markdown clickable.
// Markdown links plain-text addresses itself but never looks inside code, which
// is where agents usually put them. Fixed rules only: an address is linked
// exactly as written or left alone, never guessed or shortened.

const CANDIDATE = /(?:https?:\/\/|www\.)[^\s"`<>{}|\\^\u2013\u2014\u2018-\u201d\u2026\u3000-\u303f\uff00-\uffef]+/gi;
const MY_AX_PAGE = /^\/p\/[a-z0-9][a-z0-9-]*\/?$/;
const HOST = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+))$/;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[" };

export type UrlMatch = { start: number; end: number; href: string };

function trimEnd(raw: string): string {
  let text = raw;
  for (;;) {
    const last = text.at(-1);
    if (!last) return text;
    const opener = CLOSERS[last];
    const extraCloser = opener !== undefined && text.split(last).length > text.split(opener).length;
    if (!extraCloser && !/[.,;:!?']/.test(last)) return text;
    text = text.slice(0, -1);
  }
}

export function findUrls(text: string): UrlMatch[] {
  const page = text.trim();
  if (MY_AX_PAGE.test(page)) {
    const start = text.indexOf(page);
    return [{ start, end: start + page.length, href: page }];
  }
  const found: UrlMatch[] = [];
  for (const match of text.matchAll(CANDIDATE)) {
    const start = match.index;
    const before = text[start - 1] ?? "";
    if (/[a-z0-9@/._-]/i.test(before)) continue;
    let raw = match[0];
    if (before === "'") raw = raw.split("'", 1)[0];
    // A template or a cut-off address does not lead where it says.
    const next = text[start + raw.length] ?? "";
    if (/[<{\\\u2026]/.test(next) || /\.\.\.$/.test(raw) || /\*|\$[({A-Za-z_]/.test(raw)) continue;
    raw = trimEnd(raw);
    let url: URL;
    try { url = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw); } catch { continue; }
    if (url.username || url.password || !HOST.test(url.hostname)) continue;
    found.push({ start, end: start + raw.length, href: url.href });
  }
  return found;
}

export function mayHaveUrls(html: string): boolean {
  return html.includes("://") || html.includes("www.") || html.includes("/p/");
}

/** Link the addresses inside code. Run after highlighting, which rewrites it. */
export function linkCodeUrls(container: ParentNode): void {
  container.querySelectorAll("code").forEach((code) => {
    if (code.closest("a") || code.querySelector("a")) return;
    const text = code.textContent ?? "";
    if (!mayHaveUrls(text)) return;
    const urls = findUrls(text);
    if (!urls.length) return;
    const document = code.ownerDocument;
    const nodes: Array<{ node: Text; start: number }> = [];
    const walker = document.createTreeWalker(code, 4 /* NodeFilter.SHOW_TEXT */);
    let offset = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      nodes.push({ node, start: offset });
      offset += node.data.length;
    }
    for (const { start, end, href } of urls.reverse()) {
      // An address split by highlighting is left alone rather than linked in part.
      const home = nodes.find((item) => item.start <= start && end <= item.start + item.node.data.length);
      if (!home) continue;
      const target = home.node.splitText(start - home.start);
      target.splitText(end - start);
      const anchor = document.createElement("a");
      anchor.setAttribute("href", href);
      if (href.startsWith("/")) anchor.setAttribute("target", "_blank");
      target.replaceWith(anchor);
      anchor.appendChild(target);
    }
  });
}
