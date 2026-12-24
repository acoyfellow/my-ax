import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import { ACCENT_PRESETS, accentCss, accentShades, AWAIT_COLOR, contrastRatio, looksLikeAwait, normalizeAccent, onAccent } from "./accent";
import { accentForRender, readAccentCookie, registerAccentRoutes } from "./routes/accent";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("accepts presets and hex, rejects anything that could escape a style tag", () => {
  assert.equal(normalizeAccent(" Blood "), "blood");
  assert.equal(normalizeAccent("#ABC"), "#aabbcc");
  assert.equal(normalizeAccent("d9382e"), "#d9382e");
  for (const bad of ["", "red", "#12", "#1234567", "#fff;}</style>", "constructor", "__proto__", 7, null, {}]) {
    assert.equal(normalizeAccent(bad), null, String(bad));
  }
});

test("every accent is readable as text on both canvases, including extreme custom colours", () => {
  for (const value of [...Object.keys(ACCENT_PRESETS), "#000000", "#ffffff", "#ffff00", "#0000ff", "#808080"]) {
    const { dark, light } = accentShades(value);
    assert.ok(contrastRatio(dark, "#151413") >= 4.5, `${value} dark ${dark}`);
    assert.ok(contrastRatio(light, "#f3f1ed") >= 4.5, `${value} light ${light}`);
    assert.ok(contrastRatio(onAccent(dark), dark) >= 3, `${value} text on fill`);
  }
  assert.ok(contrastRatio(AWAIT_COLOR.dark, "#151413") >= 4.5);
  assert.ok(contrastRatio(AWAIT_COLOR.light, "#f3f1ed") >= 4.5);
});

test("the default emits nothing and no accent can touch the waiting colour", () => {
  assert.equal(accentCss("orange"), "");
  assert.equal(accentCss("nonsense"), "");
  for (const value of ["blood", "#00aa55"]) {
    assert.match(accentCss(value), /--color-brand:/);
    assert.doesNotMatch(accentCss(value), /await/);
  }
  assert.equal(looksLikeAwait(AWAIT_COLOR.dark), true);
  assert.equal(looksLikeAwait("blood"), false);
});

test("waiting surfaces use --await, never --brand", () => {
  const css = read("./styles/app.css");
  assert.equal(css.match(new RegExp(`--color-await: ${AWAIT_COLOR.light}`, "g"))?.length, 2);
  assert.ok(css.includes(`--color-await: ${AWAIT_COLOR.dark}`));
  for (const line of css.split("\n").filter((l) => l.startsWith(".reply-prompt-strip"))) assert.doesNotMatch(line, /--brand/, line);
  for (const file of ["Attention", "Desk"]) {
    const pill = read(`./ui/${file}.svelte`).split("\n").find((l) => l.includes('.notif-pill[data-tone="attention"]'));
    assert.match(pill ?? "", /--await/);
    assert.doesNotMatch(pill ?? "", /--brand/);
  }
  assert.match(read("./ui/Chat.svelte"), /<strong class="text-await">Needs your input/);
  assert.match(read("./ui/Seismograph.svelte"), /data-kind="wait"\] \{\s*fill: var\(--await/);
});

function fakeDb(options: { hang?: boolean; fail?: boolean } = {}) {
  const rows = new Map<string, string>();
  return {
    rows,
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: async () => {
          if (options.fail) throw new Error("D1 down");
          if (options.hang) return new Promise(() => {});
          const value = rows.get(`${args[0]}|${args[1]}`);
          return value === undefined ? null : sql.includes("present") ? { present: 1 } : { value_json: value };
        },
        run: async () => { rows.set(`${args[0]}|${args[1]}`, String(args[2])); return {}; },
      }),
    }),
  };
}

function harness(db: ReturnType<typeof fakeDb>) {
  const app = new Hono<any>();
  app.use("*", async (c, next) => { c.set("identity", { email: c.req.header("x-user") ?? "a@example.com" }); await next(); });
  registerAccentRoutes(app);
  app.get("/render", async (c) => c.text(await accentForRender(c as any)));
  return (path: string, init?: RequestInit) => app.request(path, init, { DB: db });
}

test("the accent is saved per user and reaches the first render", async () => {
  const request = harness(fakeDb());
  const saved = await request("/api/preferences/accent", { method: "POST", body: JSON.stringify({ value: "Blood" }) });
  assert.equal(saved.status, 200);
  assert.match(saved.headers.get("set-cookie") ?? "", /myax-accent=blood/);
  assert.equal(await (await request("/render")).text(), "blood");
  assert.equal(await (await request("/render", { headers: { "x-user": "b@example.com" } })).text(), "orange");
  const bad = await request("/api/preferences/accent", { method: "POST", body: JSON.stringify({ value: "</style>" }) });
  assert.equal(bad.status, 400);
  assert.equal((await (await request("/api/preferences/accent")).json() as any).result.value, "blood");
});

test("a slow or failing database falls back to the cookie instead of blocking the page", async () => {
  for (const db of [fakeDb({ hang: true }), fakeDb({ fail: true })]) {
    const started = Date.now();
    const response = await harness(db)("/render", { headers: { cookie: "myax-theme=dark; myax-accent=%23aabbcc" } });
    assert.equal(await response.text(), "#aabbcc");
    assert.ok(Date.now() - started < 1000);
  }
  assert.equal(readAccentCookie("myax-accent=%E0%A4%A"), "orange");
});
