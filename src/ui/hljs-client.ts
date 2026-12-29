import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import githubDarkCss from "highlight.js/styles/github-dark.css";
import githubLightCss from "highlight.js/styles/github.css";

hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("md", markdown);

/**
 * Scope a highlight.js theme sheet under a root selector while letting My AX's
 * own code-block surface control `background` (so light warm paper & dark cards
 * never flash a mismatched rectangle).
 */
function scopeTheme(rawCss: string, rootSelector: string): string {
  const cleaned = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/background(?:-color)?\s*:\s*[^;}\n]+;?/gi, "");
  return cleaned.replace(/(^|[}\n])\s*([^{}@][^{}]*)\{/g, (_m, lead: string, sel: string) => {
    const scoped = sel
      .split(",")
      .map((s) => `${rootSelector} ${s.trim()}`)
      .join(", ");
    return `${lead}${scoped} {`;
  });
}

const style = document.createElement("style");
style.dataset.hljsTheme = "dual";
style.textContent = [
  scopeTheme(githubDarkCss, ":root"),
  scopeTheme(githubLightCss, "html.light"),
  `@media (prefers-color-scheme: light) {\n${scopeTheme(githubLightCss, "html:not(.dark):not(.light)")}\n}`,
  // Keep comments slightly crisper on warm paper (#edeae3) for >=4.5:1 contrast.
  "html.light .hljs-comment, html.light .hljs-code, html.light .hljs-formula { color: #57606a; }",
  "@media (prefers-color-scheme: light) { html:not(.dark):not(.light) .hljs-comment, html:not(.dark):not(.light) .hljs-code, html:not(.dark):not(.light) .hljs-formula { color: #57606a; } }",
].join("\n");
document.head.appendChild(style);

export default hljs;
