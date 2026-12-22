// System 0 kernel inspired by github.com/acoyfellow/coi (MIT).
// Resolves high-confidence reply-prompt shapes in <1ms / 0 tokens and returns
// { abstain: true } whenever the message needs the S1 LLM classifier.

import { classifyReplyPromptFallback, shouldClassifyReplyPrompt, type ReplyPromptSpec } from "./reply-prompt";

export const COI_REPLY_PROMPT_VERSION = "coi-reply-prompt-v1";

// Deterministic FNV-1a 64-bit hex fingerprint (sync, Workers/Node/browser safe).
function fnv64Hex(input: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    h ^= BigInt(input.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, "0");
}

export const COI_REPLY_PROMPT_DIGEST = fnv64Hex(
  `${COI_REPLY_PROMPT_VERSION}:gate|checklist|slider|choice|review|confirm|none`,
);

export type CoiReplyPromptResult =
  | {
      readonly abstain: false;
      readonly spec: ReplyPromptSpec | null;
      readonly source: "coi-s0";
      readonly kernelDigest: string;
      readonly rule: string;
    }
  | {
      readonly abstain: true;
      readonly reason: string;
      readonly kernelDigest: string;
    };

const NUMERIC_CUE_RE = /\b(how many|what (?:timeout|budget|limit|size|count|threshold|cadence|percentage)|seconds|minutes|dollars|percent|%)\b/i;
const CHECKLIST_CUE_RE = /\b(which (?:ones|items|features|of these)|select (?:all|any|multiple)|pick any|check off)\b/i;
const MULTI_QUESTION_RE = /\?[^?]{8,}\?/;

export function runReplyPromptCoi(assistantText: string): CoiReplyPromptResult {
  const trimmed = assistantText.trim();
  if (!trimmed) {
    return { abstain: false, spec: null, source: "coi-s0", kernelDigest: COI_REPLY_PROMPT_DIGEST, rule: "empty" };
  }

  // Zero-token fast exit for statements with no proposal or question cue.
  if (!shouldClassifyReplyPrompt(trimmed)) {
    return { abstain: false, spec: null, source: "coi-s0", kernelDigest: COI_REPLY_PROMPT_DIGEST, rule: "statement" };
  }

  const tail = trimmed.length > 900 ? trimmed.slice(-900) : trimmed;

  // Defer nuanced shapes (sliders, multi-select checklists, multi-question endings) to S1.
  if (NUMERIC_CUE_RE.test(tail)) {
    return { abstain: true, reason: "numeric_cue", kernelDigest: COI_REPLY_PROMPT_DIGEST };
  }
  if (CHECKLIST_CUE_RE.test(tail)) {
    return { abstain: true, reason: "checklist_cue", kernelDigest: COI_REPLY_PROMPT_DIGEST };
  }
  if (MULTI_QUESTION_RE.test(tail)) {
    return { abstain: true, reason: "multi_question", kernelDigest: COI_REPLY_PROMPT_DIGEST };
  }

  // High-confidence deterministic resolution for confirm / review / numbered choice.
  const spec = classifyReplyPromptFallback(trimmed);
  if (spec) {
    return {
      abstain: false,
      spec,
      source: "coi-s0",
      kernelDigest: COI_REPLY_PROMPT_DIGEST,
      rule: spec.kind,
    };
  }

  return { abstain: true, reason: "ambiguous_prompt", kernelDigest: COI_REPLY_PROMPT_DIGEST };
}
