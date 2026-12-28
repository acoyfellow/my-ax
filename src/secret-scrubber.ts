export type KnownSecret = { name: string; value: string };
export type ScrubResult = { text: string; redactedCount: number; tags: string[] };
export type CommandGuardResult = { blocked: boolean; rule?: string; reason?: string };

const MIN_SECRET_LEN = 12;
const SECRET_ENV_NAME_RE = /(?:^|_)(?:TOKEN|SECRET|API_KEY|PRIVATE_KEY|ACCESS_KEY)(?:_|$)/i;
const KNOWN_CREDENTIAL_ENV_VARS = [
  "GH_TOKEN", "GITHUB_TOKEN", "SPORE_CREW_PASSPORT", "ASSAY_RELAY_TOKEN", "CLOUDFLARE_API_TOKEN", "CF_API_TOKEN",
  "CLOUDFLARE_ACCESS_CLIENT_SECRET", "BRIDGE_JWT_SECRET", "MASTER_KEY", "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY", "VAPID_PRIVATE_KEY", "LLM_GATEWAY_TOKEN",
  "LLM_GATEWAY_SERVICE_TOKEN_SECRET", "OPENAI_API_KEY", "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY", "MYAX_SERVICE_TOKEN_SECRET",
];

function safeB64(value: string): string | null {
  try {
    if (typeof btoa === "function") return btoa(value);
    if (typeof Buffer !== "undefined") return Buffer.from(value, "utf8").toString("base64");
  } catch {}
  return null;
}

export function collectRuntimeSecrets(env: unknown): KnownSecret[] {
  if (!env || typeof env !== "object") return [];
  const out: KnownSecret[] = [];
  const seen = new Set<string>();
  for (const [key, raw] of Object.entries(env as Record<string, unknown>)) {
    if (typeof raw !== "string") continue;
    if (!KNOWN_CREDENTIAL_ENV_VARS.includes(key) && !SECRET_ENV_NAME_RE.test(key)) continue;
    const val = raw.trim();
    if (val.length < MIN_SECRET_LEN || seen.has(val)) continue;
    seen.add(val);
    out.push({ name: key, value: val });
  }
  out.sort((a, b) => b.value.length - a.value.length);
  return out;
}

type PatternRule = { tag: string; pattern: RegExp; replacement: string };
const PATTERN_RULES: readonly PatternRule[] = [
  { tag: "pem-private-key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g, replacement: "[REDACTED:PRIVATE_KEY]" },
  { tag: "github-token", pattern: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g, replacement: "[REDACTED:GITHUB_TOKEN]" },
  { tag: "anthropic-key", pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED:ANTHROPIC_KEY]" },
  { tag: "openai-key", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g, replacement: "[REDACTED:API_KEY]" },
  { tag: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, replacement: "[REDACTED:SLACK_TOKEN]" },
  { tag: "aws-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: "[REDACTED:AWS_KEY]" },
  { tag: "bearer-header", pattern: /(Authorization:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, replacement: "$1[REDACTED:BEARER]" },
  { tag: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: "[REDACTED:JWT]" },
  { tag: "assay-relay-token", pattern: /\bmar1\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED:ASSAY_RELAY_TOKEN]" },
];

function replaceAllCount(input: string, needle: string, replacement: string): { text: string; count: number } {
  if (!needle || !input.includes(needle)) return { text: input, count: 0 };
  const parts = input.split(needle);
  return { text: parts.join(replacement), count: parts.length - 1 };
}

export function scrubSecrets(
  input: string,
  knownSecrets: readonly KnownSecret[] = [],
  extraLiterals: readonly string[] = [],
): ScrubResult {
  if (!input) return { text: "", redactedCount: 0, tags: [] };
  let text = input;
  let redactedCount = 0;
  const tagSet = new Set<string>();

  for (const s of knownSecrets) {
    if (!s.value || s.value.length < MIN_SECRET_LEN) continue;
    const r1 = replaceAllCount(text, s.value, `[REDACTED:${s.name}]`);
    if (r1.count > 0) { text = r1.text; redactedCount += r1.count; tagSet.add(`env:${s.name}`); }
    const b64 = safeB64(s.value);
    if (b64 && b64.length >= MIN_SECRET_LEN) {
      const r2 = replaceAllCount(text, b64, `[REDACTED:${s.name}_B64]`);
      if (r2.count > 0) { text = r2.text; redactedCount += r2.count; tagSet.add(`env:${s.name}:b64`); }
    }
    const enc = encodeURIComponent(s.value);
    if (enc !== s.value && enc.length >= MIN_SECRET_LEN) {
      const r3 = replaceAllCount(text, enc, `[REDACTED:${s.name}_URL]`);
      if (r3.count > 0) { text = r3.text; redactedCount += r3.count; tagSet.add(`env:${s.name}:url`); }
    }
  }

  const literals = extraLiterals.map((l) => l.trim()).filter((l) => l.length >= 6).sort((a, b) => b.length - a.length);
  for (const lit of literals) {
    const r = replaceAllCount(text, lit, "[REDACTED:LITERAL]");
    if (r.count > 0) { text = r.text; redactedCount += r.count; tagSet.add("literal"); }
  }

  for (const rule of PATTERN_RULES) {
    rule.pattern.lastIndex = 0;
    text = text.replace(rule.pattern, (...args) => {
      redactedCount += 1;
      tagSet.add(rule.tag);
      if (rule.replacement.includes("$1") && typeof args[1] === "string") {
        return rule.replacement.replace("$1", args[1]);
      }
      return rule.replacement;
    });
  }
  return { text, redactedCount, tags: [...tagSet] };
}

const GH_AUTH_TOKEN_RE = new RegExp("\\bgh\\s+auth\\s+token\\b", "i");
const CREDENTIAL_FILE_RE = new RegExp("(?:\\bcat|\\bless|\\bhead|\\btail|\\bgrep|\\bawk|\\bsed|\\bstrings|\\bxxd|\\bbase64)\\b[^|\\n]*(?:\\.config\\/gh\\/hosts\\.yml|\\.wrangler\\/config\\/default\\.toml|\\/proc\\/(?:self|\\d+)\\/environ)", "i");

export function checkCredentialDumpCommand(
  command: string,
  extraSecretNames: readonly string[] = [],
): CommandGuardResult {
  const raw = String(command ?? "").trim();
  if (!raw) return { blocked: false };
  const segments = raw.split(/(?:&&|\|\||;|\n)/).map((s) => s.trim()).filter(Boolean);
  const secretNames = [...new Set([...KNOWN_CREDENTIAL_ENV_VARS, ...extraSecretNames])];
  const alt = secretNames.map((n) => n.replace(/[^A-Z0-9_]/gi, "")).filter(Boolean).join("|");
  const echoVarRe = new RegExp(`\\b(?:echo|printf|printenv)\\b[^|\n]*\\$\\{?(?:${alt})\\b\\}?`, "i");
  const printenvNamedRe = new RegExp(`^printenv\\s+(?:${alt})\\b`, "i");

  for (const seg of segments) {
    if (GH_AUTH_TOKEN_RE.test(seg)) {
      return { blocked: true, rule: "gh-auth-token", reason: "Blocked: dumping GitHub auth token is not permitted." };
    }
    if (CREDENTIAL_FILE_RE.test(seg)) {
      return { blocked: true, rule: "credential-file-read", reason: "Blocked: reading credential files or process environ is not permitted." };
    }
    if (echoVarRe.test(seg) || printenvNamedRe.test(seg)) {
      return { blocked: true, rule: "secret-env-echo", reason: "Blocked: printing secret environment variables is not permitted." };
    }
    if (/^(?:env|printenv)(?:\s*$|\s*\|\s*(?!wc\b))/i.test(seg) || /^(?:export\s+-p|declare\s+-px)\b/i.test(seg)) {
      return { blocked: true, rule: "env-dump", reason: "Blocked: dumping the full environment is not permitted." };
    }
  }
  return { blocked: false };
}
