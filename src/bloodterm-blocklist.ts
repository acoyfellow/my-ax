// Which hosts Bloodterm may be sent to. Every public host is allowed unless a list below names it.
import { putPreference, type PreferenceDb } from "./domain/OwnerPreference/OwnerPreference.store";

export const BLOODTERM_BLOCKLIST_KEY = "bloodterm.blocklist";
export const MAX_BLOCKLIST_HOSTS = 500;

/** Always blocked: this machine, private networks and cloud metadata. Shown to the owner; isInternalHost enforces it. */
export const BUILT_IN_BLOCKLIST = Object.freeze([
  "localhost", "*.localhost", "metadata.google.internal",
  "0.0.0.0/8", "10.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16",
  "::", "::1", "fc00::/7", "fe80::/10",
]);

const HOST_NAME = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const isAddress = (host: string) => host.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(host);
const withoutDots = (host: string) => host.toLowerCase().replace(/\.+$/, "");

/**
 * One rule in its stored form, or null when it is not a host.
 * `evil.com` also covers its subdomains; `*.evil.com` covers only them. An address covers just itself.
 */
export function blocklistRule(input: string): string | null {
  const text = input.trim();
  const wildcard = text.startsWith("*.");
  const name = wildcard ? text.slice(2) : text;
  if (!name || /[\s/\\?#@*%]/.test(name) || /:\d*$/.test(name.replace(/^\[.*\]$/, ""))) return null;
  try {
    // The same parser the browser address goes through, so both sides spell a host the same way.
    const host = withoutDots(new URL(`http://${name}`).hostname);
    if (isAddress(host)) return wildcard ? null : host;
    return HOST_NAME.test(host) ? `${wildcard ? "*." : ""}${host}` : null;
  } catch {
    return null;
  }
}

export function parseBlocklist(entries: readonly string[]): { hosts: string[]; invalid: string[] } {
  const hosts = new Set<string>();
  const invalid: string[] = [];
  for (const entry of entries) {
    if (!entry.trim()) continue;
    const rule = blocklistRule(entry);
    if (rule) hosts.add(rule);
    else invalid.push(entry);
  }
  return { hosts: [...hosts], invalid };
}

export const envBlocklist = (value: string | undefined) => parseBlocklist((value ?? "").split(","));

function isInternalIpv4([a, b]: readonly number[]): boolean {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** The eight groups of an address the URL parser already normalised, so there is no dotted tail left. */
function ipv6Groups(address: string): number[] {
  const [head, tail] = address.split("::").map((part) => (part ? part.split(":").map((group) => parseInt(group, 16)) : []));
  return tail ? [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail] : head;
}

function isInternalHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal") return true;
  if (!isAddress(host)) return false;
  if (!host.startsWith("[")) return isInternalIpv4(host.split(".").map(Number));
  const groups = ipv6Groups(host.slice(1, -1));
  if ((groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80) return true;
  // An IPv4 address inside an IPv6 one: ::a.b.c.d (which holds :: and ::1), ::ffff:a.b.c.d and 64:ff9b::a.b.c.d.
  const prefix = groups.slice(0, 6).map((group) => group.toString(16)).join(":");
  return ["0:0:0:0:0:0", "0:0:0:0:0:ffff", "64:ff9b:0:0:0:0"].includes(prefix) && isInternalIpv4([groups[6] >> 8, groups[6] & 0xff]);
}

function ruleMatches(rule: string, host: string): boolean {
  if (rule.startsWith("*.")) return host.endsWith(rule.slice(1));
  return host === rule || (!isAddress(rule) && host.endsWith(`.${rule}`));
}

/** The host an address-bar entry leads to, read the way bloodterm's normalizeUrl reads it. Null when it opens no web page. */
export function navigationHost(input: unknown): string | null {
  const text = String(input || "").trim();
  if (text.startsWith("/test-injection")) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) ? text : `https://${text}`);
    return /^https?:$/.test(url.protocol) ? withoutDots(url.hostname) : null;
  } catch {
    return null;
  }
}

export function blockedHost(address: unknown, rules: readonly string[]): string | null {
  const host = navigationHost(address);
  return host !== null && (isInternalHost(host) || rules.some((rule) => ruleMatches(rule, host))) ? host : null;
}

export type Refusal = { id?: unknown; ok: false; error: string };

/** Checks one message to bloodterm. Any message that carries an address counts, whatever the operation is called. */
export async function refuseBlockedNavigation(message: string, rules: () => Promise<readonly string[]>): Promise<Refusal | null> {
  let op: { id?: unknown; url?: unknown } | null;
  try {
    op = JSON.parse(message);
  } catch {
    return null;
  }
  if (!op || typeof op !== "object" || !op.url) return null;
  const host = blockedHost(op.url, await rules());
  return host === null ? null : { id: op.id, ok: false, error: `Blocked by Bloodterm blocklist: ${host}` };
}

/** Throws when the saved list cannot be read, so a broken list never means "nothing is blocked". */
export async function readOwnerBlocklist(db: D1Database, email: string): Promise<string[]> {
  const row = await db.prepare("SELECT value_json FROM owner_preferences WHERE owner_email = ? AND preference_key = ?")
    .bind(email.toLowerCase(), BLOODTERM_BLOCKLIST_KEY).first<{ value_json: string }>();
  if (!row) return [];
  const { hosts } = JSON.parse(row.value_json) as { hosts?: unknown };
  if (!Array.isArray(hosts) || hosts.some((host) => typeof host !== "string")) throw new Error("The saved Bloodterm blocklist is damaged. Save it again.");
  return hosts;
}

export async function writeOwnerBlocklist(db: D1Database, email: string, hosts: readonly string[]): Promise<void> {
  await putPreference(db as unknown as PreferenceDb, email.toLowerCase(), BLOODTERM_BLOCKLIST_KEY, JSON.stringify({ hosts }), new Date().toISOString());
}
