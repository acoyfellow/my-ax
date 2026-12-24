// Trusted inline tool-result widget registry.
//
// Tool output is model-adjacent data. Never turn arbitrary output into HTML,
// iframe src values, or dynamic component names. Each widget type is an
// explicit allowlisted projection with bounded fields and safe fallbacks.

import { parseCodeDiffReceipt, type CodeDiffReceipt } from "../code-diff";
import { decisionReceipt, type DecisionReceipt } from "./decision-widget";

const INLINE_IMAGE_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,\s*([A-Za-z0-9+/=\r\n\t ]+)\s*$/;
// A physical-laptop screenshot can be a full Retina PNG. Keep the allowlist
// narrow, but leave enough room for the real machinectl screenshot payload
// instead of falling back to a massive raw base64 transcript.
const MAX_INLINE_IMAGE_URL_CHARS = 32_000_000;
const INTERNAL_BROWSER_REPLAY_RE = /^\/browser\/replay\/[A-Za-z0-9._~%+-]+$/;
const INTERNAL_PERSONAL_APP_LIVE_RE = /^\/p\/[a-z0-9][a-z0-9-]{0,62}\/live\/$/i;
const INTERNAL_PERSONAL_APP_PWA_RE = /^\/p\/[a-z0-9][a-z0-9-]{0,62}$/i;
const INTERNAL_MISSION_BOARD_RE = /^\/missions\/msn_[a-z0-9]{6,32}\/board$/i;
const INTERNAL_MCP_APP_RENDER_RE = /^\/api\/mcp-apps\/render\?[^\s"'<>]{4,800}$/;
const SAFE_MCP_UI_URI_RE = /^ui:\/\/[^\s"'<>]{1,500}$/;

export function browserReplayRecordingHref(replaySrc: string | undefined): string | undefined {
  if (!replaySrc) return undefined;
  const match = /^\/browser\/replay\/([A-Za-z0-9._~%+-]+)/.exec(replaySrc);
  return match ? `/api/browser/recordings/${match[1]}` : undefined;
}
const recordingChecks = new Map<string, Promise<boolean>>();

export function recordingAvailable(href: string, load: typeof fetch = (input, init) => fetch(input, init)): Promise<boolean> {
  const known = recordingChecks.get(href);
  if (known) return known;
  const check = load(href, { method: "HEAD", credentials: "include", headers: { accept: "application/json" } })
    .then((response) => response.ok)
    .catch(() => false);
  recordingChecks.set(href, check);
  return check;
}

// Match the RFC-4122 structure (group boundaries + version 1-5 + variant 8-b),
// same as the Svelte/audio artifact routes below — a bare {36} char class also
// accepted 36 hyphens or a wrong-boundary string.
const INTERNAL_RASTER_ARTIFACT_RE = /^\/api\/artifacts\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INTERNAL_SVELTE_ARTIFACT_RE = /^\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/preview(?:\?v=[0-9a-f]{8,64})?$/i;
const SOURCE_HASH_RE = /^[0-9a-f]{8,64}$/i;
const INTERNAL_AUDIO_MESSAGE_RE = /^\/api\/audio\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const INTERNAL_COMPUTER_PREVIEW_RE = /^\/api\/computers\/([a-z0-9][a-z0-9-]{0,62})\/screen\/(?:\?.*)?$/;
const AUDIO_VOICES = new Set(["alloy", "echo", "fable", "onyx", "nova", "shimmer"]);
const MAX_BROWSER_TEXT_CHARS = 2_000;

export type ToolResultWidget =
  | {
      kind: "delegation-group";
      runs: Array<{
        runId?: string;
        taskFingerprint?: string;
        label?: string;
        status: "pending" | "completed" | "error" | "interrupted" | "aborted" | "deferred";
        summary?: string;
        error?: string;
        attempts?: number;
        details?: string;
      }>;
      live: boolean;
    }
  | {
      kind: "browser-run";
      status: "done" | "error";
      heading: string;
      engine?: "kitesurf" | "chromium";
      elapsedMs?: number;
      title?: string;
      url?: string;
      text?: string;
      screenshotSrc?: string;
      replaySrc?: string;
      liveViewUrl?: string;
      recordingHref?: string;
    }
  | { kind: "inline-raster-image"; src: string; alt: string; caption?: string }
  | {
      kind: "generated-images";
      prompt?: string;
      images: Array<{ src?: string; alt: string; model: string; caption?: string; error?: string }>;
    }
  | { kind: "inline-video"; src: string; label: string; title?: string; bytes?: number; mime?: string }
  | { kind: "svelte-artifact"; src: string; title: string; artifactId: string }
  | {
      kind: "mcp-app";
      server: string;
      toolName: string;
      resourceUri: string;
      title: string;
      renderUrl: string;
      toolInput?: Record<string, unknown>;
      toolResultText?: string;
    }
  | { kind: "personal-app"; slug: string; title: string; description?: string; liveUrl: string; pwaUrl: string }
  | {
      kind: "mission-card";
      id: string;
      title: string;
      status: string;
      goal?: string;
      ticksUsed: number;
      maxTicks: number;
      spentUsd: number;
      budgetUsd: number;
      boardUrl: string;
      sessionId?: string;
    }
  | { kind: "named-computer"; src: string; title: string; computerId: string }
  | { kind: "audio-message"; src: string; title: string; audioId: string; voice: string }
  | CodeDiffReceipt
  | DecisionReceipt
  | {
      kind: "reusable-tool-candidate";
      /** Nonempty, model-adjacent identity used to collapse duplicate cards within one conversation. */
      fingerprint: string;
      /** Proposed identity as suggested by the producer — the owner edits it in Settings before enabling. */
      proposedName: string;
      /** Owner-scoped behavior in effect for this candidate. */
      approvalMode: "review" | "auto";
      proposedDescription: string;
      /** Exact capabilities the sandboxed run actually used (allowlisted strings). */
      capabilities: string[];
      /** Short label naming the source of the code (currently always the work_code call itself). */
      source: string;
      /** Bounded raw source preview for the disclosure panel. Never HTML. */
      sourceCode: string;
      /** Bounded JSON preview of result or error, for the disclosure panel. */
      resultPreview?: string;
    }
  | { kind: "raw-text"; text: string };

function decodeJsonOnce(value: unknown): unknown {
  if (typeof value !== "string" || !value.startsWith("{")) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function boundedText(value: unknown, max = MAX_BROWSER_TEXT_CHARS): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function inlineRasterImageSrc(value: unknown): string | null {
  if (typeof value === "string") {
    if (value.length > MAX_INLINE_IMAGE_URL_CHARS) return null;
    // Some tool transports preserve harmless whitespace after the comma or
    // wrap the base64 body. Normalize it before giving the URL to <img> so a
    // machinectl screenshot never degrades into a raw base64 dump.
    const match = value.trim().match(INLINE_IMAGE_RE);
    if (match) return "data:" + match[1] + ";base64," + match[2].replace(/\s+/g, "");
    const decoded = decodeJsonOnce(value.trim());
    return decoded === value ? null : inlineRasterImageSrc(decoded);
  }
  if (typeof value === "object" && value !== null) {
    // Direct machinectl_call outputs wrap the payload in content; the
    // preferred machinectl_code surface wraps returned method values in
    // result. Both paths remain constrained to validated raster data URLs.
    if ("content" in value) return inlineRasterImageSrc((value as { content?: unknown }).content);
    if ("result" in value) return inlineRasterImageSrc((value as { result?: unknown }).result);
  }
  return null;
}

function rasterArtifactWidget(value: unknown, toolName: string): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return rasterArtifactWidget((decoded as { content?: unknown }).content, toolName);
  if ("result" in decoded) return rasterArtifactWidget((decoded as { result?: unknown }).result, toolName);
  const result = decoded as Record<string, unknown>;
  if (result.kind !== "raster-artifact" || typeof result.src !== "string" || !INTERNAL_RASTER_ARTIFACT_RE.test(result.src)) return null;
  const model = boundedText(result.model, 80);
  const prompt = boundedText(result.prompt, 160);
  const dims =
    typeof result.width === "number" && typeof result.height === "number"
      ? `${result.width}x${result.height}`
      : undefined;
  const seed = typeof result.seed === "number" ? `seed ${result.seed}` : undefined;
  const captionParts = [model, dims, seed].filter(Boolean);
  const alt = prompt ?? (model ? `${toolName} (${model})` : `${toolName} screenshot`);
  return {
    kind: "inline-raster-image",
    src: result.src,
    alt,
    caption: captionParts.length > 0 ? captionParts.join(" · ") : undefined,
  };
}

function generatedImagesWidget(value: unknown): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return generatedImagesWidget((decoded as { content?: unknown }).content);
  if ("result" in decoded) return generatedImagesWidget((decoded as { result?: unknown }).result);
  const result = decoded as Record<string, unknown>;
  if (result.kind !== "generated-images" || !Array.isArray(result.images) || result.images.length === 0) return null;
  const prompt = boundedText(result.prompt, 160);
  const images = result.images
    .slice(0, 6)
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const item = entry as Record<string, unknown>;
      const model = boundedText(item.model, 80) ?? boundedText(item.resolvedModel, 80) ?? "image";
      if (typeof item.src === "string" && INTERNAL_RASTER_ARTIFACT_RE.test(item.src)) {
        const dims =
          typeof item.width === "number" && typeof item.height === "number"
            ? `${item.width}x${item.height}`
            : undefined;
        const seed = typeof item.seed === "number" ? `seed ${item.seed}` : undefined;
        const captionParts = [model, dims, seed].filter(Boolean);
        return {
          src: item.src,
          alt: prompt ? `${prompt} (${model})` : model,
          model,
          caption: captionParts.join(" · "),
        };
      }
      const error = boundedText(item.error, 200);
      if (error) return { alt: model, model, error };
      return null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (images.length === 0) return null;
  return { kind: "generated-images", prompt, images };
}

function videoArtifactWidget(value: unknown, toolName: string): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return videoArtifactWidget((decoded as { content?: unknown }).content, toolName);
  if ("result" in decoded) return videoArtifactWidget((decoded as { result?: unknown }).result, toolName);
  const result = decoded as Record<string, unknown>;
  // storeInlineMediaArtifact emits { kind: "video-artifact", src: "/api/artifacts/<uuid>" }.
  // Only same-origin owner-scoped artifact routes may become a <video> src.
  if (result.kind !== "video-artifact" || typeof result.src !== "string" || !INTERNAL_RASTER_ARTIFACT_RE.test(result.src)) return null;
  const title = boundedText(result.title, 120);
  const bytes = typeof result.bytes === "number" && Number.isFinite(result.bytes) && result.bytes > 0 ? Math.round(result.bytes) : undefined;
  const mime = typeof result.mime === "string" && result.mime.startsWith("video/") ? result.mime : undefined;
  return {
    kind: "inline-video",
    src: result.src,
    label: title ?? `${toolName} video`,
    ...(title ? { title } : {}),
    ...(bytes !== undefined ? { bytes } : {}),
    ...(mime ? { mime } : {}),
  };
}

function namedComputerWidget(value: unknown): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return namedComputerWidget((decoded as { content?: unknown }).content);
  if ("result" in decoded) return namedComputerWidget((decoded as { result?: unknown }).result);
  const result = decoded as Record<string, unknown>;
  const match = typeof result.src === "string" ? result.src.match(INTERNAL_COMPUTER_PREVIEW_RE) : null;
  if (result.kind !== "named-computer" || !match || typeof result.computerId !== "string") return null;
  if (result.computerId !== match[1]) return null;
  return { kind: "named-computer", src: result.src as string, title: boundedText(result.title, 120) ?? result.computerId, computerId: result.computerId };
}

function missionWidget(value: unknown): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return missionWidget((decoded as { content?: unknown }).content);
  if ("result" in decoded) return missionWidget((decoded as { result?: unknown }).result);
  const record = decoded as Record<string, unknown>;
  if (record.kind !== "mission" || typeof record.mission !== "object" || record.mission === null) return null;
  const m = record.mission as Record<string, unknown>;
  const id = boundedText(m.id, 64);
  const boardUrl = typeof m.boardUrl === "string" ? m.boardUrl : "";
  if (!id || !INTERNAL_MISSION_BOARD_RE.test(boardUrl)) return null;
  return {
    kind: "mission-card",
    id,
    title: boundedText(m.title, 140) ?? id,
    status: boundedText(m.status, 32) ?? "draft",
    goal: boundedText(m.goal, 240),
    ticksUsed: typeof m.ticksUsed === "number" ? m.ticksUsed : 0,
    maxTicks: typeof m.maxTicks === "number" ? m.maxTicks : 40,
    spentUsd: typeof m.spentUsd === "number" ? m.spentUsd : 0,
    budgetUsd: typeof m.budgetUsd === "number" ? m.budgetUsd : 5,
    boardUrl,
    sessionId: boundedText(m.sessionId, 80),
  };
}

function personalAppWidget(value: unknown): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return personalAppWidget((decoded as { content?: unknown }).content);
  if ("result" in decoded) return personalAppWidget((decoded as { result?: unknown }).result);
  const result = decoded as Record<string, unknown>;
  if (result.kind !== "personal-app") return null;
  const slug = boundedText(result.slug, 64);
  const liveUrl = typeof result.liveUrl === "string" ? result.liveUrl : "";
  const pwaUrl = typeof result.pwaUrl === "string" ? result.pwaUrl : "";
  if (!slug || !INTERNAL_PERSONAL_APP_LIVE_RE.test(liveUrl) || !INTERNAL_PERSONAL_APP_PWA_RE.test(pwaUrl)) return null;
  return {
    kind: "personal-app",
    slug,
    title: boundedText(result.title, 120) ?? slug,
    description: boundedText(result.description, 200),
    liveUrl,
    pwaUrl,
  };
}

function svelteArtifactWidget(value: unknown): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return svelteArtifactWidget((decoded as { content?: unknown }).content);
  if ("result" in decoded) return svelteArtifactWidget((decoded as { result?: unknown }).result);
  const result = decoded as Record<string, unknown>;
  const match = typeof result.src === "string" ? result.src.match(INTERNAL_SVELTE_ARTIFACT_RE) : null;
  if (result.kind !== "svelte-artifact" || !match || typeof result.artifactId !== "string" || result.artifactId.toLowerCase() !== match[1].toLowerCase()) return null;
  let src = result.src as string;
  if (!src.includes("?v=") && typeof result.sourceHash === "string" && SOURCE_HASH_RE.test(result.sourceHash)) {
    src = `${src}?v=${result.sourceHash}`;
  }
  return { kind: "svelte-artifact", src, title: boundedText(result.title, 120) ?? "Interactive artifact", artifactId: result.artifactId };
}

function audioMessageWidget(value: unknown): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return audioMessageWidget((decoded as { content?: unknown }).content);
  if ("result" in decoded) return audioMessageWidget((decoded as { result?: unknown }).result);
  const result = decoded as Record<string, unknown>;
  const match = typeof result.src === "string" ? result.src.match(INTERNAL_AUDIO_MESSAGE_RE) : null;
  if (result.kind !== "audio-message" || !match || typeof result.audioId !== "string" || result.audioId.toLowerCase() !== match[1].toLowerCase()) return null;
  const voice = typeof result.voice === "string" && AUDIO_VOICES.has(result.voice) ? result.voice : "alloy";
  return { kind: "audio-message", src: result.src as string, title: boundedText(result.title, 120) ?? "Voice message", audioId: result.audioId, voice };
}

function delegationGroupWidget(value: unknown, toolName: string): ToolResultWidget | null {
  if (toolName !== "delegate_many") return null;
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  if ("content" in decoded) return delegationGroupWidget((decoded as { content?: unknown }).content, toolName);
  if ("result" in decoded && !Array.isArray((decoded as { results?: unknown }).results)) {
    return delegationGroupWidget((decoded as { result?: unknown }).result, toolName);
  }
  const results = (decoded as { results?: unknown }).results;
  if (!Array.isArray(results)) return null;
  const statuses = new Set(["pending", "completed", "error", "interrupted", "aborted", "deferred"]);
  const runs = results.slice(0, 2).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const run = item as Record<string, unknown>;
    if (typeof run.status !== "string" || !statuses.has(run.status)) return [];
    const detailsValue = run.output;
    let details: string | undefined;
    if (detailsValue !== undefined) {
      try { details = JSON.stringify(detailsValue, null, 2).slice(0, 4_000); } catch { details = String(detailsValue).slice(0, 4_000); }
    }
    return [{
      runId: boundedText(run.runId, 200),
      taskFingerprint: boundedText(run.taskFingerprint, 200),
      label: boundedText(run.label, 80),
      status: run.status as "pending" | "completed" | "error" | "interrupted" | "aborted" | "deferred",
      summary: boundedText(run.summary, 500),
      error: boundedText(run.error, 500),
      attempts: typeof run.attempts === "number" && Number.isInteger(run.attempts) ? Math.max(1, Math.min(2, run.attempts)) : undefined,
      details,
    }];
  });
  return runs.length ? { kind: "delegation-group", runs, live: false } : null;
}

function codeDiffWidget(value: unknown, toolName: string): CodeDiffReceipt | null {
  if (toolName !== "show_diff") return null;
  return parseCodeDiffReceipt(decodeJsonOnce(value));
}

function browserRunWidget(value: unknown): ToolResultWidget | null {
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null || !("kind" in decoded)) return null;
  const result = decoded as Record<string, unknown>;
  if (result.kind !== "browser-run") return null;

  const status = result.status === "done" ? "done" : "error";
  const replayUrl = boundedText(result.replayUrl, 500);
  // Only same-origin app-owned replay routes may become iframe sources. An
  // arbitrary tool result can never make the chat client embed an external URL.
  const replaySrc = replayUrl && INTERNAL_BROWSER_REPLAY_RE.test(replayUrl)
    ? `${replayUrl}?embed=1`
    : undefined;
  const screenshot = boundedText(result.screenshotSrc, 500);
  const screenshotSrc = screenshot && INTERNAL_RASTER_ARTIFACT_RE.test(screenshot) ? screenshot : undefined;

  const engine = result.engine === "kitesurf" || result.engine === "chromium" ? result.engine : undefined;
  const elapsedMs = typeof result.elapsedMs === "number" && Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0
    ? Math.round(result.elapsedMs)
    : undefined;
  const rawLiveView = boundedText(result.liveViewUrl, 2_000);
  let liveViewUrl: string | undefined;
  if (rawLiveView) {
    try {
      const lv = new URL(rawLiveView);
      if (lv.protocol === "https:" && lv.hostname === "live.browser.run") liveViewUrl = lv.toString();
    } catch {}
  }

  return {
    kind: "browser-run",
    status,
    heading: status === "done" ? "Browser run completed" : "Browser run failed",
    ...(engine ? { engine } : {}),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    title: boundedText(result.title, 300),
    url: boundedText(result.url, 1_000),
    text: boundedText(result.textPreview ?? result.error),
    screenshotSrc,
    replaySrc,
    ...(liveViewUrl ? { liveViewUrl } : {}),
    recordingHref: browserReplayRecordingHref(replaySrc),
  };
}

/** Recognized capability namespace prefixes, gate-kept so we never surface arbitrary
 *  producer-supplied strings on the owner-visible card. */
const CAPABILITY_ALLOWED_PREFIXES = ["workspace.", "machine.", "page.", "codemode."];
const CAPABILITY_MAX = 24;
const PROPOSED_NAME_MAX = 80;
const PROPOSED_DESCRIPTION_MAX = 240;
const SOURCE_LABEL_MAX = 60;
const SOURCE_CODE_MAX = 32_000;
const RESULT_PREVIEW_MAX = 1_000;
const FINGERPRINT_MAX = 128;

function safeCapability(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > 64) return false;
  if (!/^[a-z][a-z0-9]*\.[a-z_][a-z0-9_]*$/i.test(value)) return false;
  return CAPABILITY_ALLOWED_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * Resolve a work_code tool result into a reusable-tool candidate card.
 *
 * Fails closed and returns null unless ALL of these hold:
 *   - toolName === "work_code"
 *   - ok === true (no error in the sandboxed run)
 *   - reusableToolCandidate.eligible === true
 *   - reusableToolCandidate.fingerprint is a nonempty, bounded string
 *   - suggestedRecipe is a well-formed object with a nonempty proposed name
 *   - inferredCapabilities is an array of allowlisted capability strings
 *
 * Any other shape falls through to the ordinary inert raw-text receipt.
 */
function reusableToolCandidateWidget(value: unknown, toolName: string): ToolResultWidget | null {
  if (toolName !== "work_code") return null;
  const decoded = decodeJsonOnce(value);
  if (typeof decoded !== "object" || decoded === null) return null;
  const result = decoded as Record<string, unknown>;

  if (result.ok !== true) return null;

  const candidate = result.reusableToolCandidate;
  if (typeof candidate !== "object" || candidate === null) return null;
  const meta = candidate as Record<string, unknown>;
  if (meta.eligible !== true) return null;
  if (typeof meta.fingerprint !== "string") return null;
  const fingerprint = meta.fingerprint.trim();
  if (!fingerprint || fingerprint.length > FINGERPRINT_MAX) return null;

  const suggested = result.suggestedRecipe;
  if (typeof suggested !== "object" || suggested === null) return null;
  const recipe = suggested as Record<string, unknown>;
  const proposedName = boundedText(recipe.name, PROPOSED_NAME_MAX);
  if (!proposedName) return null;
  const proposedDescription = boundedText(recipe.description, PROPOSED_DESCRIPTION_MAX) ?? "";
  const approvalMode = result.reusableToolApprovalMode === "auto" ? "auto" : "review";

  if (!Array.isArray(result.inferredCapabilities)) return null;
  const capabilities = (result.inferredCapabilities as unknown[])
    .filter(safeCapability)
    .slice(0, CAPABILITY_MAX);
  // Every reported capability must survive the allowlist — a producer that
  // slips an unrecognized capability in should not silently render at all.
  if (capabilities.length !== result.inferredCapabilities.length) return null;

  if (typeof result.sourceCode !== "string" || result.sourceCode.length === 0) return null;

  const sourceLabel = boundedText(result.source, SOURCE_LABEL_MAX) ?? "work_code";

  let resultPreview: string | undefined;
  try { resultPreview = JSON.stringify(result.result ?? null, null, 2).slice(0, RESULT_PREVIEW_MAX); } catch {}

  return {
    kind: "reusable-tool-candidate",
    fingerprint,
    proposedName,
    proposedDescription,
    approvalMode,
    capabilities,
    source: sourceLabel,
    sourceCode: result.sourceCode.slice(0, SOURCE_CODE_MAX),
    resultPreview,
  };
}

/** Pull human-readable text out of the common tool-result envelopes so a
 *  <pre> shows real line breaks instead of a JSON blob with escaped \n. A
 *  machinectl/MCP read-screen returns { content: [{ type: "text", text }] } and
 *  code-mode wraps values in { result }/{ output }/{ stdout }; JSON.stringify-ing
 *  those turns the inner newlines into literal backslash-n (the owner's bug).
 *  Returns a string when a text payload is recognized, else null. Bounded
 *  recursion; only unwraps string-bearing shapes, so structured results still
 *  fall through to the JSON pretty-print. */
function extractDisplayText(value: unknown, depth = 0): string | null {
  if (depth > 4 || value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    // A JSON-encoded string/object hiding real newlines: decode once and retry.
    if ((trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"')) ) {
      try {
        const decoded = JSON.parse(trimmed);
        if (decoded !== value) {
          const inner = extractDisplayText(decoded, depth + 1);
          if (inner !== null) return inner;
          if (typeof decoded === "string") return decoded;
        }
      } catch { /* not JSON — fall through */ }
    }
    return value;
  }
  if (typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  // MCP tool result: { content: [{ type: "text", text }] } (join text parts).
  if (Array.isArray(obj.content)) {
    const parts = obj.content
      .filter((p): p is { type?: string; text?: unknown } => typeof p === "object" && p !== null)
      .filter((p) => p.type === undefined || p.type === "text")
      .map((p) => (typeof p.text === "string" ? p.text : null))
      .filter((t): t is string => t !== null);
    if (parts.length) return parts.join("");
  }
  // Code-mode / shell wrappers around a text payload.
  for (const key of ["text", "stdout", "output", "result"] as const) {
    if (key in obj) {
      const inner = extractDisplayText(obj[key], depth + 1);
      if (inner !== null) return inner;
    }
  }
  return null;
}

function rawText(value: unknown): string {
  if (typeof value === "string") {
    const unwrapped = extractDisplayText(value);
    return unwrapped ?? value;
  }
  const text = extractDisplayText(value);
  if (text !== null) return text;
  try {
    return JSON.stringify(value ?? "", null, 2);
  } catch {
    return String(value ?? "");
  }
}

/** Resolve a tool output to exactly one allowlisted renderer. Add future
 * widgets here deliberately; unknown payloads remain inert raw text. */
export function resolveToolResultWidget(value: unknown, toolName = "tool"): ToolResultWidget {
  const decision = decisionReceipt(value, toolName);
  if (decision) return decision;

  const codeDiff = codeDiffWidget(value, toolName);
  if (codeDiff) return codeDiff;

  // The Svelte chat transport does not currently expose the official
  // `agent-tool-event` EventTarget consumed by useAgentToolEvents. Render the
  // retained delegate_many result truthfully as a terminal snapshot; do not
  // imply live progress. Reconnect/history replay re-resolves the same output.
  const delegation = delegationGroupWidget(value, toolName);
  if (delegation) return delegation;

  const namedComputer = namedComputerWidget(value);
  if (namedComputer) return namedComputer;

function mcpAppWidget(value: unknown): Extract<ToolResultWidget, { kind: "mcp-app" }> | null {
  const tryObj = (obj: Record<string, unknown>, fullText?: string): Extract<ToolResultWidget, { kind: "mcp-app" }> | null => {
    if (obj.__myax_mcp_app__ !== true) return null;
    const server = typeof obj.server === "string" ? obj.server.trim() : "";
    const toolName = typeof obj.toolName === "string" ? obj.toolName.trim() : "";
    const resourceUri = typeof obj.resourceUri === "string" ? obj.resourceUri.trim() : "";
    const renderUrl = typeof obj.renderUrl === "string" ? obj.renderUrl.trim() : "";
    if (!server || !toolName || !SAFE_MCP_UI_URI_RE.test(resourceUri) || !INTERNAL_MCP_APP_RENDER_RE.test(renderUrl)) {
      return null;
    }
    const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim().slice(0, 120) : `${server} · ${toolName}`;
    const toolInput = obj.toolInput && typeof obj.toolInput === "object" && !Array.isArray(obj.toolInput)
      ? (obj.toolInput as Record<string, unknown>)
      : undefined;
    return {
      kind: "mcp-app",
      server,
      toolName,
      resourceUri,
      title,
      renderUrl,
      ...(toolInput ? { toolInput } : {}),
      ...(fullText ? { toolResultText: fullText } : {}),
    };
  };

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const direct = tryObj(value as Record<string, unknown>);
    if (direct) return direct;
  }

  const text = typeof value === "string" ? value : rawText(value);
  if (!text || !text.includes("__myax_mcp_app__")) return null;
  const markerIdx = text.lastIndexOf('{"__myax_mcp_app__"');
  if (markerIdx < 0) return null;
  const candidate = text.slice(markerIdx).trim();
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const lead = text.slice(0, markerIdx).trim();
      return tryObj(parsed as Record<string, unknown>, lead || undefined);
    }
  } catch {}
  return null;
}

  const svelteArtifact = svelteArtifactWidget(value);
  if (svelteArtifact) return svelteArtifact;
  const mcpApp = mcpAppWidget(value);
  if (mcpApp) return mcpApp;
  const personalApp = personalAppWidget(value);
  if (personalApp) return personalApp;
  const missionCard = missionWidget(value);
  if (missionCard) return missionCard;

  const audioMessage = audioMessageWidget(value);
  if (audioMessage) return audioMessage;

  const browserRun = browserRunWidget(value);
  if (browserRun) return browserRun;

  const rasterArtifact = rasterArtifactWidget(value, toolName);
  if (rasterArtifact) return rasterArtifact;
  const generatedBatch = generatedImagesWidget(value);
  if (generatedBatch) return generatedBatch;

  const videoArtifact = videoArtifactWidget(value, toolName);
  if (videoArtifact) return videoArtifact;

  const imageSrc = inlineRasterImageSrc(value);
  if (imageSrc) return { kind: "inline-raster-image", src: imageSrc, alt: `${toolName} screenshot` };

  const reusableToolCandidate = reusableToolCandidateWidget(value, toolName);
  if (reusableToolCandidate) return reusableToolCandidate;

  return { kind: "raw-text", text: rawText(value) };
}

/**
 * Given a chronological list of tool-call receipts, decide which reusable-tool
 * candidate cards should render as candidate cards vs. collapse to their inert
 * raw receipt.
 *
 * Rule: within one conversation, only the newest call for each fingerprint
 * renders a candidate card. Older duplicates keep their receipt container but
 * their widget kind is downgraded so no second card is emitted.
 *
 * Pure and deterministic — the list order is authoritative; the caller passes
 * whatever order it renders in.
 */
export interface CandidateReceipt {
  /** Stable id for this receipt (typically the tool-call id). */
  id: string;
  /** Widget kind resolved by resolveToolResultWidget for this receipt. */
  widgetKind: ToolResultWidget["kind"];
  /** Fingerprint from a resolved reusable-tool-candidate widget, if any. */
  fingerprint?: string;
}

/**
 * Return the set of receipt ids that should render as reusable-tool candidate
 * cards. Every receipt is preserved by the caller; this only says which of them
 * are the "newest per fingerprint" card. Non-candidates are never in the set.
 */
export function selectVisibleReusableToolCandidates(receipts: readonly CandidateReceipt[]): Set<string> {
  const newest = new Map<string, string>();
  for (const receipt of receipts) {
    if (receipt.widgetKind !== "reusable-tool-candidate") continue;
    if (!receipt.fingerprint) continue;
    // Later receipts overwrite earlier ones — the last iteration wins, i.e. the
    // newest chronological occurrence for each fingerprint.
    newest.set(receipt.fingerprint, receipt.id);
  }
  return new Set(newest.values());
}
