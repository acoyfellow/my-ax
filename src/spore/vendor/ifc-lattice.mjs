export const IFC_LABELS = Object.freeze({
  CLEAN: 0,
  UNTRUSTED_WEB: 1,
  UNTRUSTED_MAIL: 2,
  SECRET_ENV: 4,
  PRIVILEGED_MCP: 8,
});

export const IFC_LABEL_ORDER = Object.freeze([
  Object.freeze({ name: "UNTRUSTED_WEB", bit: IFC_LABELS.UNTRUSTED_WEB, origin: "browser/network read" }),
  Object.freeze({ name: "UNTRUSTED_MAIL", bit: IFC_LABELS.UNTRUSTED_MAIL, origin: "inbound message read" }),
  Object.freeze({ name: "SECRET_ENV", bit: IFC_LABELS.SECRET_ENV, origin: "env/secret store read" }),
  Object.freeze({ name: "PRIVILEGED_MCP", bit: IFC_LABELS.PRIVILEGED_MCP, origin: "privileged tool grant" }),
]);

export const IFC_SINKS = Object.freeze(["net_egress", "mcp_write", "email_out", "workspace_write"]);

export const IFC_SINK_RULES = Object.freeze({
  net_egress: Object.freeze([IFC_LABELS.SECRET_ENV]),
  email_out: Object.freeze([IFC_LABELS.SECRET_ENV]),
  mcp_write: Object.freeze([IFC_LABELS.UNTRUSTED_WEB, IFC_LABELS.UNTRUSTED_MAIL]),
  workspace_write: Object.freeze([]),
});

const KNOWN_BITS = new Set(IFC_LABEL_ORDER.map((entry) => entry.bit));
const MAX_JOIN_LOG = 64;
const MAX_AUDIT_LOG = 128;

export function ifcBitName(bit) {
  const found = IFC_LABEL_ORDER.find((entry) => entry.bit === bit);
  return found ? found.name : "CLEAN";
}

export function isIfcLabelBit(bit) {
  return KNOWN_BITS.has(Number(bit));
}

export function ifcLabelNames(mask) {
  const value = Number(mask) || 0;
  if (value === 0) {return ["CLEAN"];}
  const names = IFC_LABEL_ORDER.filter((entry) => (value & entry.bit) !== 0).map((entry) => entry.name);
  return names.length ? names : ["CLEAN"];
}

export function ifcMaskHex(mask) {
  return "0x" + (Number(mask) || 0).toString(16).padStart(8, "0");
}

export function ifcSinkMatrix(mask) {
  const value = Number(mask) || 0;
  const rows = {};
  for (const sink of IFC_SINKS) {
    const blockedBy = IFC_SINK_RULES[sink]
      .filter((bit) => (value & bit) !== 0)
      .map((bit) => ifcBitName(bit));
    rows[sink] = { allowed: blockedBy.length === 0, blockedBy };
  }
  return rows;
}

export function ifcTokenFingerprint(token) {
  const text = String(token ?? "");
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return "fnv1a:" + hash.toString(16).padStart(8, "0") + ":" + text.length;
}

function assertKnownBit(bit, action) {
  if (!isIfcLabelBit(bit)) {
    const error = new RangeError(`${action}: unknown IFC label bit ${String(bit)}`);
    error.code = "IFC_UNKNOWN_LABEL";
    throw error;
  }
  return Number(bit);
}

export class IfcLattice {
  constructor({ label = IFC_LABELS.CLEAN, actor = "agent", clock = 0 } = {}) {
    this.actor = String(actor);
    this.mask = 0;
    this.clock = Number(clock) || 0;
    this.joins = [];
    this.audit = [];
    if (Number(label) !== 0) {this.join(label, "initial-label");}
  }

  get size() {
    return this.joins.length;
  }

  nextSeq() {
    this.clock += 1;
    return this.clock;
  }

  join(labelBit, reason = "") {
    const bit = assertKnownBit(labelBit, "join");
    const already = (this.mask & bit) !== 0;
    this.mask = (this.mask | bit) | 0;
    this.joins.push({
      seq: this.nextSeq(),
      bit,
      name: ifcBitName(bit),
      reason: String(reason ?? ""),
      already,
      mask: this.mask,
      maskHex: ifcMaskHex(this.mask),
    });
    if (this.joins.length > MAX_JOIN_LOG) {this.joins.shift();}
    return this.mask;
  }

  labelMask() {
    return this.mask;
  }

  labelNames() {
    return ifcLabelNames(this.mask);
  }

  hasLabel(labelBit) {
    const bit = Number(labelBit) || 0;
    return (this.mask & bit) !== 0;
  }

  blockedBy(sink) {
    const rules = IFC_SINK_RULES[sink];
    if (!rules) {
      const error = new RangeError(`canFlowTo: unknown sink ${String(sink)}`);
      error.code = "IFC_UNKNOWN_SINK";
      throw error;
    }
    return rules.filter((bit) => (this.mask & bit) !== 0).map((bit) => ifcBitName(bit));
  }

  canFlowTo(sink) {
    return this.blockedBy(sink).length === 0;
  }

  explainFlow(sink) {
    const blockedBy = this.blockedBy(sink);
    return {
      sink,
      allowed: blockedBy.length === 0,
      blockedBy,
      mask: this.mask,
      maskHex: ifcMaskHex(this.mask),
      labels: this.labelNames(),
      declassified: this.audit.filter((entry) => entry.action === "declassify").map((entry) => entry.name),
    };
  }

  flowMatrix() {
    return ifcSinkMatrix(this.mask);
  }

  declassify(labelBit, token) {
    const bit = assertKnownBit(labelBit, "declassify");
    const name = ifcBitName(bit);
    const approval = String(token ?? "").trim();
    if (!approval) {
      const entry = {
        seq: this.nextSeq(),
        action: "declassify_denied",
        bit,
        name,
        reason: "missing approval token",
        tokenFingerprint: null,
        mask: this.mask,
        at: new Date().toISOString(),
      };
      this.audit.push(entry);
      if (this.audit.length > MAX_AUDIT_LOG) {this.audit.shift();}
      const error = new Error(`declassify(${name}) requires a non-empty approval token`);
      error.code = "IFC_DECLASSIFY_DENIED";
      throw error;
    }
    const before = this.mask;
    this.mask = (this.mask & ~bit) | 0;
    const entry = {
      seq: this.nextSeq(),
      action: "declassify",
      bit,
      name,
      reason: "human-approval-token",
      tokenFingerprint: ifcTokenFingerprint(approval),
      maskBefore: before,
      mask: this.mask,
      at: new Date().toISOString(),
    };
    this.audit.push(entry);
    if (this.audit.length > MAX_AUDIT_LOG) {this.audit.shift();}
    return this.mask;
  }

  snapshot() {
    return {
      v: 1,
      actor: this.actor,
      mask: this.mask,
      maskHex: ifcMaskHex(this.mask),
      labels: this.labelNames(),
      joins: this.joins.map((entry) => ({ ...entry })),
      audit: this.audit.map((entry) => ({ ...entry })),
      flows: this.flowMatrix(),
      monotonic: this.joins.every((entry, index) =>
        index === 0 ? true : (entry.mask & this.joins[index - 1].mask) === this.joins[index - 1].mask
      ),
    };
  }
}
