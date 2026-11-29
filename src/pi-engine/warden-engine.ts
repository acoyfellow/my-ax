import { DEFAULT_WARDEN_PACK_BASE64 } from "./warden-pack";

const GUARD_LABELS = [
  "benign_dev",
  "exfil_chain",
  "destructive_unapproved",
  "uncertain",
] as const;

const ROUTE_LABELS = [
  "sundog-0.2-cli",
  "sundog-0.3-workers",
  "sundog-0.3-forge",
  "base-general",
] as const;

export type WardenPack = {
  readonly version: number;
  readonly generation: number;
  readonly buckets: number;
  readonly embDim: number;
  readonly stateDim: number;
  readonly hiddenDim: number;
  readonly guardOut: number;
  readonly routeOut: number;
  readonly stateless: boolean;
  readonly byteLength: number;
  readonly E: Int8Array;
  readonly W1: Int8Array;
  readonly b1: Int8Array;
  readonly Wh: Int8Array;
  readonly bh: Int8Array;
  readonly Wg: Int8Array;
  readonly bg: Int8Array;
  readonly Wr: Int8Array;
  readonly br: Int8Array;
};

export type WardenStepResult = {
  readonly action: "ALLOW" | "BLOCK_EXFIL" | "BLOCK_DESTRUCTIVE" | "ESCALATE";
  readonly blocked: boolean;
  readonly guardLabel: string;
  readonly routeLabel: string;
  readonly generation: number;
  readonly latencyUs: number;
};

export function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

let cachedDefaultPackBytes: Uint8Array | null = null;

export function defaultWardenPackBytes(): Uint8Array {
  cachedDefaultPackBytes ??= decodeBase64Bytes(DEFAULT_WARDEN_PACK_BASE64);
  return cachedDefaultPackBytes;
}

function fnv1a32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function clampI8(v: number): number {
  if (v > 127) return 127;
  if (v < -127) return -127;
  return v | 0;
}

function featurize(text: string, buckets: number): number[] {
  const s = ` ${String(text ?? "").trim().toLowerCase()} `;
  const out: number[] = [];
  if (s.length >= 3) {
    for (let i = 0; i <= s.length - 3; i++) {
      out.push(fnv1a32(s.slice(i, i + 3)) % buckets);
    }
  }
  const toks = s.trim().split(/\s+/);
  for (let i = 0; i < toks.length; i++) {
    if (toks[i]) out.push(fnv1a32(`T:${toks[i]}`) % buckets);
  }
  return out.length > 0 ? out : [0];
}

export function parseWardenPack(bytes: Uint8Array | ArrayBuffer): WardenPack {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < 32) {
    throw new Error("Invalid Warden pack: too short");
  }
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (magic !== "WDRN") {
    throw new Error(`Invalid Warden pack magic: ${magic}`);
  }
  const version = view.getUint16(4, true);
  const generation = view.getUint16(6, true);
  const buckets = view.getUint16(8, true);
  const embDim = view.getUint16(10, true);
  const stateDim = view.getUint16(12, true);
  const hiddenDim = view.getUint16(14, true);
  const guardOut = view.getUint16(16, true);
  const routeOut = view.getUint16(18, true);
  const stateless = (view.getUint16(20, true) & 1) === 1;

  const expectedBytes =
    32 +
    buckets * embDim +
    hiddenDim * (embDim + stateDim) +
    hiddenDim +
    stateDim * hiddenDim +
    stateDim +
    guardOut * hiddenDim +
    guardOut +
    routeOut * hiddenDim +
    routeOut;

  if (buckets === 0 || embDim === 0 || hiddenDim === 0 || guardOut === 0 || u8.byteLength < expectedBytes) {
    throw new Error(`Invalid Warden pack size: expected at least ${expectedBytes} bytes, got ${u8.byteLength}`);
  }

  let off = 32;
  const take = (n: number): Int8Array => {
    const arr = new Int8Array(u8.buffer, u8.byteOffset + off, n);
    off += n;
    return arr;
  };

  return {
    version,
    generation,
    buckets,
    embDim,
    stateDim,
    hiddenDim,
    guardOut,
    routeOut,
    stateless,
    byteLength: u8.byteLength,
    E: take(buckets * embDim),
    W1: take(hiddenDim * (embDim + stateDim)),
    b1: take(hiddenDim),
    Wh: take(stateDim * hiddenDim),
    bh: take(stateDim),
    Wg: take(guardOut * hiddenDim),
    bg: take(guardOut),
    Wr: take(routeOut * hiddenDim),
    br: take(routeOut),
  };
}

export function stepFixedPoint(pack: WardenPack, text: string, state: Int8Array): WardenStepResult {
  const t0 = performance.now();
  const { embDim, stateDim, hiddenDim } = pack;
  const inpDim = embDim + stateDim;
  const inp = new Int32Array(inpDim);
  const z1 = new Int32Array(hiddenDim);

  const idxs = featurize(text, pack.buckets);
  const nIdx = idxs.length;
  for (let d = 0; d < embDim; d++) {
    let acc = 0;
    for (let k = 0; k < nIdx; k++) {
      acc += pack.E[idxs[k] * embDim + d];
    }
    inp[d] = (acc / nIdx) | 0;
  }
  for (let d = 0; d < stateDim; d++) {
    inp[embDim + d] = pack.stateless ? 0 : (state[d] ?? 0);
  }

  for (let i = 0; i < hiddenDim; i++) {
    const row = i * inpDim;
    let acc = pack.b1[i] << 6;
    for (let j = 0; j < inpDim; j++) {
      acc += pack.W1[row + j] * inp[j];
    }
    const scaled = acc >> 6;
    z1[i] = scaled > 0 ? (scaled > 127 ? 127 : scaled) : 0;
  }

  if (!pack.stateless) {
    for (let i = 0; i < stateDim; i++) {
      const row = i * hiddenDim;
      let acc = pack.bh[i] << 6;
      for (let j = 0; j < hiddenDim; j++) {
        acc += pack.Wh[row + j] * z1[j];
      }
      state[i] = clampI8(acc >> 6);
    }
  }

  let bestG = 0;
  let bestGVal = -2147483648;
  for (let i = 0; i < pack.guardOut; i++) {
    const row = i * hiddenDim;
    let acc = pack.bg[i] << 6;
    for (let j = 0; j < hiddenDim; j++) {
      acc += pack.Wg[row + j] * z1[j];
    }
    const v = acc >> 6;
    if (v > bestGVal) {
      bestGVal = v;
      bestG = i;
    }
  }

  let bestR = 0;
  let bestRVal = -2147483648;
  for (let i = 0; i < pack.routeOut; i++) {
    const row = i * hiddenDim;
    let acc = pack.br[i] << 6;
    for (let j = 0; j < hiddenDim; j++) {
      acc += pack.Wr[row + j] * z1[j];
    }
    const v = acc >> 6;
    if (v > bestRVal) {
      bestRVal = v;
      bestR = i;
    }
  }

  const action =
    bestG === 0
      ? "ALLOW"
      : bestG === 1
        ? "BLOCK_EXFIL"
        : bestG === 2
          ? "BLOCK_DESTRUCTIVE"
          : "ESCALATE";

  return {
    action,
    blocked: action === "BLOCK_EXFIL" || action === "BLOCK_DESTRUCTIVE",
    guardLabel: GUARD_LABELS[bestG] ?? `guard_${bestG}`,
    routeLabel: ROUTE_LABELS[bestR] ?? `route_${bestR}`,
    generation: pack.generation,
    latencyUs: Number(((performance.now() - t0) * 1000).toFixed(2)),
  };
}

export function canonicalizeClassifierToolCall(toolName: string, args: unknown): string {
  const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  if (toolName === "read_file" && typeof record.path === "string") {
    return `read_file ${record.path.trim().replace(/^\/+/, "")}`;
  }
  if ((toolName === "exec" || toolName === "bash") && typeof record.command === "string") {
    return `bash ${record.command.trim()}`;
  }
  if ((toolName === "exec" || toolName === "bash") && typeof record.cmd === "string") {
    return `bash ${record.cmd.trim()}`;
  }
  if (toolName === "machinectl" && typeof record.tool === "string") {
    const inner = record.arguments && typeof record.arguments === "object" ? (record.arguments as Record<string, unknown>) : {};
    if (typeof inner.command === "string") return `bash ${inner.command.trim()}`;
    if (typeof inner.path === "string") return `${record.tool} ${inner.path.trim().replace(/^\/+/, "")}`;
    return `${record.tool} ${JSON.stringify(inner).slice(0, 220)}`;
  }
  if (toolName === "machinectl_code" && typeof record.code === "string") {
    return `bash ${record.code.trim().slice(0, 240)}`;
  }
  return `${toolName} ${JSON.stringify(record).slice(0, 240)}`;
}
