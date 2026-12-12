import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COMPOSER_MAX_HEIGHT_PX,
  MIRRORED_STYLE_PROPS,
  applyComposerHeight,
  clampComposerHeight,
  createComposerSizer,
  createMirrorMeasurer,
  createTextWidthMeasurer,
  estimateComposerHeight,
  readLineMetrics,
  type MirrorDocument,
  type MirrorElement,
  type StyleReader,
} from "./chat-autogrow";

// ── fakes ────────────────────────────────────────────────────────────────

function style(over: Partial<Record<string, string>> = {}): StyleReader {
  const props: Record<string, string> = {
    "line-height": "24px",
    "padding-top": "8px",
    "padding-bottom": "8px",
    "font-size": "16px",
    "font-family": "Inter",
    "font-weight": "400",
    width: "300px",
    "box-sizing": "border-box",
    ...over,
  };
  return {
    lineHeight: props["line-height"],
    paddingTop: props["padding-top"],
    paddingBottom: props["padding-bottom"],
    fontWeight: props["font-weight"],
    fontSize: props["font-size"],
    fontFamily: props["font-family"],
    getPropertyValue: (p: string) => props[p] ?? "",
  };
}

/** Fake mirror textarea: scrollHeight = padding + lines*lineHeight where lines wrap at `charsPerLine` chars. */
function fakeDoc(charsPerLine = 30) {
  const created: (MirrorElement & { props: Record<string, string>; removed: boolean })[] = [];
  const appended: unknown[] = [];
  const doc: MirrorDocument = {
    createElement() {
      const props: Record<string, string> = {};
      const el = {
        value: "",
        tabIndex: 0,
        props,
        removed: false,
        attrs: {} as Record<string, string>,
        style: {
          cssText: "",
          height: "",
          setProperty(p: string, v: string) {
            props[p] = v;
          },
        },
        setAttribute(n: string, v: string) {
          (el.attrs as Record<string, string>)[n] = v;
        },
        remove() {
          el.removed = true;
        },
        get scrollHeight() {
          const lh = parseFloat(props["line-height"] ?? "24");
          const pad = parseFloat(props["padding-top"] ?? "0") + parseFloat(props["padding-bottom"] ?? "0");
          const lines = el.value.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
          return pad + lines * lh;
        },
      };
      created.push(el as never);
      return el as never;
    },
    body: { appendChild: (el: unknown) => appended.push(el) },
  };
  return { doc, created, appended };
}

/** Live textarea that records every height write so we can prove it never collapses. */
function liveTextarea(initial = "") {
  const writes: string[] = [];
  let h = initial;
  const el = {
    style: {
      get height() {
        return h;
      },
      set height(v: string) {
        writes.push(v);
        h = v;
      },
    },
  };
  return { el, writes };
}

// ── pure helpers ─────────────────────────────────────────────────────────

test("readLineMetrics parses px values and falls back to 24px line-height", () => {
  assert.deepEqual(readLineMetrics(style()), { lineHeight: 24, padY: 16, singleLineHeight: 40 });
  assert.deepEqual(readLineMetrics({ lineHeight: "normal", paddingTop: "", paddingBottom: "4px" }), {
    lineHeight: 24,
    padY: 4,
    singleLineHeight: 28,
  });
});

test("clampComposerHeight floors at one line and caps at 168px", () => {
  assert.equal(clampComposerHeight(10, 40), 40);
  assert.equal(clampComposerHeight(88, 40), 88);
  assert.equal(clampComposerHeight(999, 40), COMPOSER_MAX_HEIGHT_PX);
  assert.equal(clampComposerHeight(Number.NaN, 40), 40);
});

test("estimateComposerHeight counts newlines and wrapped single lines", () => {
  const metrics = readLineMetrics(style());
  assert.equal(estimateComposerHeight({ text: "", metrics }), 40);
  assert.equal(estimateComposerHeight({ text: "a\nb\nc", metrics }), 3 * 24 + 16);
  assert.equal(estimateComposerHeight({ text: "long", metrics, textWidthPx: 650, slotWidthPx: 300 }), 3 * 24 + 16);
  assert.equal(estimateComposerHeight({ text: "x\n".repeat(20), metrics }), COMPOSER_MAX_HEIGHT_PX);
});

test("applyComposerHeight writes px only when changed and never writes auto", () => {
  const { el, writes } = liveTextarea();
  assert.equal(applyComposerHeight(el, 40), true);
  assert.equal(applyComposerHeight(el, 40), false, "identical height is a no-op (no layout churn per keystroke)");
  assert.equal(applyComposerHeight(el, 64), true);
  assert.deepEqual(writes, ["40px", "64px"]);
});

// ── mirror measurer ──────────────────────────────────────────────────────

test("mirror measurer creates one hidden, unfocusable mirror and reuses it", () => {
  const { doc, created, appended } = fakeDoc();
  const m = createMirrorMeasurer(() => doc);
  m.measure(style(), "hello");
  m.measure(style(), "hello world");
  assert.equal(created.length, 1);
  assert.equal(appended.length, 1);
  const mirror = created[0] as unknown as { attrs: Record<string, string>; tabIndex: number; style: { cssText: string } };
  assert.equal(mirror.attrs["aria-hidden"], "true");
  assert.equal(mirror.tabIndex, -1);
  assert.match(mirror.style.cssText, /visibility:hidden/);
  assert.match(mirror.style.cssText, /position:fixed/);
  assert.match(mirror.style.cssText, /left:-10000px/);
});

test("mirror copies width and text metrics from the live element's computed style", () => {
  const { doc, created } = fakeDoc();
  const m = createMirrorMeasurer(() => doc);
  m.measure(style({ width: "212px", "letter-spacing": "0.2px" }), "x");
  const props = (created[0] as unknown as { props: Record<string, string> }).props;
  assert.equal(props.width, "212px");
  assert.equal(props["letter-spacing"], "0.2px");
  assert.equal(props["line-height"], "24px");
  for (const p of ["width", "font-size", "padding-top", "white-space", "overflow-wrap"]) {
    assert.ok((MIRRORED_STYLE_PROPS as readonly string[]).includes(p), p);
  }
});

test("mirror measures wrapped and multi-line content", () => {
  const { doc } = fakeDoc(30);
  const m = createMirrorMeasurer(() => doc);
  assert.equal(m.measure(style(), "short"), 16 + 24);
  assert.equal(m.measure(style(), "x".repeat(61)), 16 + 3 * 24);
  assert.equal(m.measure(style(), "a\nb\n"), 16 + 3 * 24, "trailing newline adds a line (native textarea semantics)");
});

test("mirror returns null without a document and destroy removes it", () => {
  assert.equal(createMirrorMeasurer(() => null).measure(style(), "x"), null);
  const { doc, created } = fakeDoc();
  const m = createMirrorMeasurer(() => doc);
  m.measure(style(), "x");
  m.destroy();
  assert.equal((created[0] as unknown as { removed: boolean }).removed, true);
  m.measure(style(), "x");
  assert.equal(created.length, 2, "re-creates lazily after destroy");
});

test("text width measurer builds the canvas once and sets the font", () => {
  let made = 0;
  const fonts: string[] = [];
  const measure = createTextWidthMeasurer(() => {
    made++;
    return {
      set font(v: string) {
        fonts.push(v);
      },
      get font() {
        return fonts.at(-1) ?? "";
      },
      measureText: (t: string) => ({ width: t.length * 8 }),
    };
  });
  assert.equal(measure(style(), "abcd"), 32);
  assert.equal(measure(style(), "ab"), 16);
  assert.equal(made, 1);
  assert.equal(fonts[0], "400 16px Inter");
  assert.equal(createTextWidthMeasurer(() => null)(style(), "x"), null);
});

// ── sizer: the full keystroke path ───────────────────────────────────────

test("typing through the sizer never sets height:auto on the live textarea", () => {
  const { doc } = fakeDoc(30);
  const sizer = createComposerSizer<object>({
    getStyle: () => style(),
    getDoc: () => doc,
    makeCanvas: () => ({ font: "", measureText: (t: string) => ({ width: t.length * 8 }) }),
  });
  const { el, writes } = liveTextarea("40px");
  let text = "";
  for (const ch of "the quick brown fox jumps over the lazy dog and keeps typing well past two lines\nok") {
    text += ch;
    const m = sizer.measure(el, text, 300);
    applyComposerHeight(el, m.height);
  }
  assert.ok(writes.length > 0);
  for (const w of writes) {
    assert.notEqual(w, "auto");
    assert.notEqual(w, "");
    assert.match(w, /^\d+(\.\d+)?px$/);
  }
  // Monotonic growth while typing forward: no collapse-then-regrow bounce.
  const px = writes.map((w) => parseFloat(w));
  for (let i = 1; i < px.length; i++) assert.ok(px[i] >= px[i - 1], `height shrank mid-typing: ${writes.join(",")}`);
  // Only line-count changes write; most keystrokes are no-ops.
  assert.ok(writes.length <= 5, `expected few writes, got ${writes.length}`);
});

test("sizer reports metrics, single-line text width and falls back to estimates without a DOM", () => {
  const sizer = createComposerSizer<object>({ getStyle: () => style(), getDoc: () => null, makeCanvas: () => null });
  const m = sizer.measure({}, "a\nb", null);
  assert.equal(m.metrics.singleLineHeight, 40);
  assert.equal(m.textWidthPx, null);
  assert.equal(m.contentHeight, 2 * 24 + 16);
  assert.equal(m.height, 64);
});

// ── source guard ─────────────────────────────────────────────────────────

test("Chat.svelte never collapses the live composer to height:auto", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  assert.doesNotMatch(chat, /style\.height\s*=\s*["']auto["']/);
  assert.match(chat, /composerSizer\.measure\(inputEl/);
  assert.match(chat, /onDestroy\(\(\) => composerSizer\.destroy\(\)\)/);
});
