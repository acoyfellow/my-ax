import { extractPredictionText, latestEntryAnchor } from "./predictive-reply";

export type ReplyPromptKind = "none" | "confirm" | "choice" | "checklist" | "review" | "slider";
export type ReplyPromptTone = "primary" | "danger" | "ghost";
export type ReplyPromptOption = { label: string; value: string; tone?: ReplyPromptTone };
export type ReplyPromptSlider = { min: number; max: number; step: number; value: number; unit?: string };

export type ReplyPromptSpec = {
  kind: Exclude<ReplyPromptKind, "none">;
  prompt: string;
  options?: ReplyPromptOption[];
  slider?: ReplyPromptSlider;
  cosm: string;
};

const PROPOSAL_CUE_RE =
  /\?|(?:^|[\s.,;:])(want me to|want to|should i|shall i|would you like|do you want|ready (?:for me )?to|ready whenever|let me know (?:if|which|when)|tell me (?:if|which|when)|pick one|choose one|which one|which option|go ahead and|give (?:me )?the go[- ]ahead|say the word|standing by for your|say\s+\*{0,2}[a-z0-9 ]+\*{0,2}\s+and i['’]ll)\b/i;

const CONSEQUENTIAL_RE =
  /\b(deploy\w*|push\w*|publish\w*|merge\w*|delete\w*|destroy\w*|drop\w*|migrat\w*|production|prod|live|billing|secret\w*|credential\w*|permission\w*|overwrite|force[- ]push|revert|rollback)\b/i;

const SENSITIVE_INPUT_RE = /password|private key|bearer\s+\S|api[_ -]?key|client[_ -]?secret/i;

const YES_NO_LEAD_RE =
  /\b(want me to|do you want me to|should i|shall i|would you like me to|can i|may i|ready for me to|are you ready to|ready whenever you|say the word|give (?:me )?the go[- ]ahead|okay to|ok to|good to|if you want me to)\b/i;

const CHOICE_CUE_RE =
  /\b(which(?: one| option| approach| path| bundle| pack| mode)?|choose|pick(?: one)?|prefer)\b/i;

function sanitizeText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[uuid]")
    .replace(/bearer\s+\S+/gi, "bearer [redacted]")
    .trim();
}

function cleanLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const s = raw
    .replace(/[`*_~#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  return s.length > maxLen ? s.slice(0, maxLen - 1).trimEnd() + "…" : s;
}

function tailSegment(text: string, maxChars = 2200): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return trimmed.slice(-maxChars);
}

export function shouldClassifyReplyPrompt(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 12) return false;
  return PROPOSAL_CUE_RE.test(tailSegment(trimmed, 2200));
}

export function toCosmWire(spec: Omit<ReplyPromptSpec, "cosm">): string {
  const lines = [`row gap=8 pad=10 card=true`, `  text "${spec.prompt.replace(/"/g, '\\"')}"`];
  if (spec.kind === "slider" && spec.slider) {
    const s = spec.slider;
    const unit = s.unit ? ` unit="${s.unit.replace(/"/g, '\\"')}"` : "";
    lines.push(`  slider id=reply_value min=${s.min} max=${s.max} step=${s.step} value=${s.value}${unit}`);
    lines.push(`  button id=reply_submit label="Set" variant=primary`);
    return lines.join("\n");
  }
  for (const [idx, opt] of (spec.options ?? []).entries()) {
    const variant = opt.tone === "primary" ? "primary" : opt.tone === "danger" ? "danger" : "ghost";
    const kind = spec.kind === "checklist" ? "checkbox" : "button";
    lines.push(`  ${kind} id=opt_${idx} label="${opt.label.replace(/"/g, '\\"')}" variant=${variant}`);
  }
  if (spec.kind === "checklist") {
    lines.push(`  button id=reply_submit label="Send selected" variant=primary`);
  }
  return lines.join("\n");
}

function finalizeSpec(raw: Omit<ReplyPromptSpec, "cosm">): ReplyPromptSpec {
  return { ...raw, cosm: toCosmWire(raw) };
}

function extractClosingQuestion(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const lines = normalized
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^[-*]{3,}$/.test(l));
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 14); i -= 1) {
    const line = lines[i]!;
    if (line.includes("?") || PROPOSAL_CUE_RE.test(line)) {
      const cleaned = cleanLine(line, 88);
      if (cleaned) return cleaned;
    }
  }
  return cleanLine(lines.at(-1) ?? "", 88);
}

function extractTrailingChoices(text: string): ReplyPromptOption[] {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const found: ReplyPromptOption[] = [];
  for (let i = lines.length - 1; i >= 0 && found.length < 4; i -= 1) {
    const line = lines[i]!;
    const m = line.match(/^(?:[-*]\s+)?(?:\*\*)?(?:Option\s+)?([1-4A-D])[).:]\s*(?:\*\*)?(.+)$/i);
    if (!m) {
      if (found.length >= 2) break;
      continue;
    }
    const body = m[2]!.replace(/\s*\([^)]*\)\s*$/, "").split(/\s+[—–-]\s+/)[0] ?? m[2]!;
    const label = cleanLine(body, 36);
    if (!label) continue;
    const value = cleanLine(`${m[1]}: ${body}`, 120) || label;
    if (!found.some((o) => o.label.toLowerCase() === label.toLowerCase())) {
      found.unshift({ label, value, tone: "ghost" });
    }
  }
  return found.length >= 2 ? found : [];
}

export function classifyReplyPromptFallback(text: string): ReplyPromptSpec | null {
  if (!shouldClassifyReplyPrompt(text)) return null;
  const tail = tailSegment(text, 2200);
  const prompt = extractClosingQuestion(tail);
  if (!prompt) return null;

  const choices = extractTrailingChoices(tail);
  if (choices.length >= 2 && (CHOICE_CUE_RE.test(tail) || /\?/.test(prompt))) {
    {
      return finalizeSpec({
        kind: "choice",
        prompt,
        options: choices.map((c, idx) => ({ ...c, tone: idx === 0 ? "primary" : "ghost" })),
      });
    }
  }

  if (YES_NO_LEAD_RE.test(prompt) || (YES_NO_LEAD_RE.test(tail) && /\?/.test(prompt))) {
    if (CONSEQUENTIAL_RE.test(prompt)) {
      return finalizeSpec({
        kind: "review",
        prompt,
        options: [
          { label: "Approve", value: "Approve and proceed.", tone: "primary" },
          { label: "Reject", value: "No, hold off on that.", tone: "danger" },
        ],
      });
    }
    return finalizeSpec({
      kind: "confirm",
      prompt,
      options: [
        { label: "Yes", value: "Yes, go ahead.", tone: "primary" },
        { label: "No", value: "No, skip that.", tone: "ghost" },
      ],
    });
  }

  const sayMatch = tail.match(/\bsay\s+\*{0,2}([a-z][a-z0-9 -]{2,28})\*{0,2}\s+and i['’]ll\b/i);
  if (sayMatch) {
    const phrase = cleanLine(sayMatch[1], 32);
    if (phrase) {
      const isDanger = CONSEQUENTIAL_RE.test(phrase);
      return finalizeSpec({
        kind: isDanger ? "review" : "confirm",
        prompt: prompt || `Ready to proceed?`,
        options: [
          { label: phrase.charAt(0).toUpperCase() + phrase.slice(1), value: phrase, tone: "primary" },
          { label: isDanger ? "Hold off" : "No", value: "No, hold off for now.", tone: isDanger ? "danger" : "ghost" },
        ],
      });
    }
  }

  return null;
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((p: { type?: unknown; text?: unknown }) => p?.type === "text" && typeof p.text === "string")
    .map((p: { text: string }) => p.text)
    .join(" ");
}

export function replyPromptInput(entries: readonly Record<string, unknown>[]): {
  id: number;
  text: string;
  messages: Array<{ role: string; content: string }>;
} | null {
  const anchor = latestEntryAnchor(entries);
  if (anchor < 0) return null;
  let lastAssistant = "";
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    const msg = Array.isArray(entry.model) ? entry.model.at(-1) : null;
    if (!msg) continue;
    if (msg.role === "user") break;
    if (msg.role !== "assistant") continue;
    if (msg.stopReason && msg.stopReason !== "stop" && msg.stopReason !== "end_turn") return null;
    const raw = contentToText(msg.content);
    if (raw.trim()) {
      lastAssistant = raw;
      break;
    }
  }
  if (!lastAssistant || SENSITIVE_INPUT_RE.test(lastAssistant)) return null;
  if (!shouldClassifyReplyPrompt(lastAssistant)) return null;
  const snippet = tailSegment(sanitizeText(lastAssistant), 2200);
  return {
    id: anchor,
    text: lastAssistant,
    messages: [
      {
        role: "system",
        content: [
          "You classify what interactive reply UI to show right above the chat composer for an AI assistant's closing message.",
          "Return ONLY compact JSON (no prose, no markdown fences). Schema:",
          '{"kind":"none"|"confirm"|"choice"|"checklist"|"review"|"slider","prompt":"short question <=72 chars","options":[{"label":"<=28 chars","value":"reply text to send","tone":"primary"|"danger"|"ghost"}],"slider":{"min":0,"max":100,"step":1,"value":50,"unit":""}}',
          "Rules:",
          "- none: finished statement, no question or proposal waiting for user input.",
          "- confirm: simple yes/no proposal (e.g. 'want me to update X?'). 2 options: Yes / No.",
          "- review: proposal involving deploy, push, publish, merge, delete, migration, prod, billing, or credentials. 2 options: Approve / Reject.",
          "- choice: 2-4 mutually exclusive options the user should pick one of.",
          "- checklist: 2-4 independent items the user may select multiple of.",
          "- slider: asking for a numeric parameter (budget, timeout, limit, count, percentage).",
          "- Never output markdown or secrets. Keep labels concise and thumb-friendly.",
        ].join("\n"),
      },
      { role: "user", content: snippet },
    ],
  };
}

function normalizeOptions(raw: unknown, kind: ReplyPromptKind): ReplyPromptOption[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ReplyPromptOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { label?: unknown; value?: unknown; tone?: unknown };
    const label = cleanLine(rec.label, 36);
    const value = cleanLine(rec.value ?? rec.label, 160);
    if (!label || !value) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const tone: ReplyPromptTone =
      rec.tone === "primary" || rec.tone === "danger" || rec.tone === "ghost"
        ? rec.tone
        : out.length === 0
          ? "primary"
          : kind === "review" && out.length === 1
            ? "danger"
            : "ghost";
    out.push({ label, value, tone });
    if (out.length >= 4) break;
  }
  return out;
}

export function parseReplyPrompt(raw: unknown): ReplyPromptSpec | null {
  let text = extractPredictionText(raw);
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const kind = parsed.kind;
  if (kind === "none" || typeof kind !== "string") return null;
  if (!["confirm", "choice", "checklist", "review", "slider"].includes(kind)) return null;
  const typedKind = kind as Exclude<ReplyPromptKind, "none">;
  const prompt = cleanLine(parsed.prompt, 88);
  if (!prompt) return null;

  if (typedKind === "slider") {
    const s = parsed.slider as Record<string, unknown> | undefined;
    if (!s || typeof s !== "object") return null;
    const min = Number(s.min);
    const max = Number(s.max);
    const step = Number(s.step ?? 1);
    const value = Number(s.value ?? min);
    if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step) || !Number.isFinite(value)) return null;
    if (max <= min || step <= 0) return null;
    const clamped = Math.min(max, Math.max(min, value));
    const unit = cleanLine(s.unit, 16) || undefined;
    return finalizeSpec({ kind: "slider", prompt, slider: { min, max, step, value: clamped, ...(unit ? { unit } : {}) } });
  }

  let options = normalizeOptions(parsed.options, typedKind);
  if (options.length < 2) {
    if (typedKind === "confirm") {
      options = [
        { label: "Yes", value: "Yes, go ahead.", tone: "primary" },
        { label: "No", value: "No, skip that.", tone: "ghost" },
      ];
    } else if (typedKind === "review") {
      options = [
        { label: "Approve", value: "Approve and proceed.", tone: "primary" },
        { label: "Reject", value: "No, hold off on that.", tone: "danger" },
      ];
    } else {
      return null;
    }
  }
  return finalizeSpec({ kind: typedKind, prompt, options });
}
