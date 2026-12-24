import { asSchema, jsonSchema, type FlexibleSchema } from "ai";
import { MODEL_TOOL_OUTPUT_LIMIT_BYTES } from "./model-tool-output-limit";

export { MODEL_TOOL_OUTPUT_LIMIT_BYTES };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** Bound model-visible tool output without cutting through a UTF-8 code point. */
export function limitModelToolOutput(
  output: string,
  limitBytes = MODEL_TOOL_OUTPUT_LIMIT_BYTES,
): string {
  const bytes = encoder.encode(output);
  if (bytes.byteLength <= limitBytes) return output;

  let retainedBytes = limitBytes;
  let prefix = "";
  while (retainedBytes > 0) {
    try {
      prefix = decoder.decode(bytes.subarray(0, retainedBytes));
      break;
    } catch {
      retainedBytes -= 1;
    }
  }

  return `${prefix}\n\n[truncated: original ${bytes.byteLength} bytes, retained ${retainedBytes} bytes]`;
}

/** The Pi engine drops everything past 2,000 lines or 50 KB, including our own notes, so stay under both. */
export const ENGINE_SAFE_LINES = 1_900;
export const ENGINE_SAFE_BYTES = 48 * 1024;

/** The longest start of `text` within the limits; `text` itself when it fits. */
export function headWithin(text: string, limits: { chars?: number; bytes?: number; lines?: number } = {}): string {
  const { chars = Infinity, bytes = ENGINE_SAFE_BYTES, lines = ENGINE_SAFE_LINES } = limits;
  let end = Math.min(text.length, chars);
  let from = 0;
  for (let line = 0; line < lines; line += 1) {
    const next = text.indexOf("\n", from);
    if (next < 0 || next >= end) { from = -1; break; }
    from = next + 1;
  }
  if (from >= 0) end = Math.min(end, from);
  const head = end === text.length ? text : text.slice(0, end);
  return encoder.encode(head).byteLength <= bytes ? head : wholeCharacters(head, bytes);
}

function wholeCharacters(text: string, bytes: number): string {
  const room = new Uint8Array(bytes);
  return text.slice(0, encoder.encodeInto(text, room).read);
}

export type SpillWriter = (path: string, content: string) => Promise<void>;

export const TOOL_OUTPUT_SPILL_DIR = "/home/user/.my-ax/tool-output";

export function spillPath(toolName: string, now: Date = new Date()): string {
  const safeName = toolName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "tool";
  return `${TOOL_OUTPUT_SPILL_DIR}/${now.toISOString().replace(/[:.]/g, "-")}-${safeName}-${crypto.randomUUID().slice(0, 8)}.txt`;
}

export async function limitModelToolOutputWithSpill(
  output: string,
  toolName: string,
  writeSpill: SpillWriter | undefined,
  limitBytes = MODEL_TOOL_OUTPUT_LIMIT_BYTES,
): Promise<string> {
  const totalBytes = encoder.encode(output).byteLength;
  const head = headWithin(output, { bytes: limitBytes });
  if (head === output) return output;
  const notice = (detail: string) => `\n[INCOMPLETE RESULT: this output was cut off. ${detail} Do not report counts, totals, or "none found" from this partial view.]`;
  if (!writeSpill) return head + notice("The full output was not saved.");
  const path = spillPath(toolName);
  try {
    await writeSpill(path, output);
  } catch {
    return head + notice("Saving the full output failed.");
  }
  const footer = notice(`The full ${totalBytes}-byte output is saved at ${path}; read or grep that file for the rest.`);
  return headWithin(output, { bytes: Math.max(1024, limitBytes - encoder.encode(footer).byteLength) }) + footer;
}

/** Cap one tool result value (string capped directly; oversized non-strings
 * are serialized and capped) so model-visible output stays bounded. */
export function limitToolResultValue(value: unknown): unknown {
  if (typeof value === "string") return limitModelToolOutput(value);
  if (value == null) return value;
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return value;
  }
  if (typeof serialized !== "string") return value;
  if (new TextEncoder().encode(serialized).byteLength <= MODEL_TOOL_OUTPUT_LIMIT_BYTES) return value;
  return limitModelToolOutput(serialized);
}

const aiSdkSchemaSymbol = Symbol.for("vercel.ai.schema");

function hasUnsupportedRegexLookaround(pattern: string): boolean {
  let insideCharacterClass = false;

  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (character === "[") {
      insideCharacterClass = true;
      continue;
    }
    if (character === "]" && insideCharacterClass) {
      insideCharacterClass = false;
      continue;
    }
    if (insideCharacterClass || character !== "(" || pattern[index + 1] !== "?") continue;

    const assertionType = pattern[index + 2];
    if (assertionType === "=" || assertionType === "!") return true;
    if (assertionType === "<" && (pattern[index + 3] === "=" || pattern[index + 3] === "!")) return true;
  }

  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function copyJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyJsonValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [key, copyJsonValue(nestedValue)]));
}

function sanitizeSchemaValue(value: unknown): unknown {
  return isRecord(value) ? sanitizeSchemaObject(value) : copyJsonValue(value);
}

function sanitizeSchemaMap(value: unknown): unknown {
  if (!isRecord(value)) return copyJsonValue(value);
  return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [key, sanitizeSchemaValue(nestedValue)]));
}

function sanitizePatternProperties(value: unknown): unknown {
  if (!isRecord(value)) return copyJsonValue(value);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([pattern]) => !hasUnsupportedRegexLookaround(pattern))
      .map(([pattern, schema]) => [pattern, sanitizeSchemaValue(schema)]),
  );
}

function sanitizeSchemaArray(value: unknown): unknown {
  return Array.isArray(value) ? value.map(sanitizeSchemaValue) : copyJsonValue(value);
}

function sanitizeDependencies(value: unknown): unknown {
  if (!isRecord(value)) return copyJsonValue(value);
  return Object.fromEntries(Object.entries(value).map(([key, dependency]) => [
    key,
    isRecord(dependency) || typeof dependency === "boolean" ? sanitizeSchemaValue(dependency) : copyJsonValue(dependency),
  ]));
}

function sanitizeSchemaObject(schema: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "pattern" && typeof value === "string" && hasUnsupportedRegexLookaround(value)) continue;
    if (key === "patternProperties") {
      sanitized[key] = sanitizePatternProperties(value);
      continue;
    }
    if (key === "properties" || key === "$defs" || key === "definitions" || key === "dependentSchemas") {
      sanitized[key] = sanitizeSchemaMap(value);
      continue;
    }
    if (key === "allOf" || key === "anyOf" || key === "oneOf" || key === "prefixItems") {
      sanitized[key] = sanitizeSchemaArray(value);
      continue;
    }
    if (key === "additionalProperties" || key === "additionalItems" || key === "contains" || key === "contentSchema" || key === "else" || key === "if" || key === "items" || key === "not" || key === "propertyNames" || key === "then" || key === "unevaluatedItems" || key === "unevaluatedProperties") {
      sanitized[key] = Array.isArray(value) && key === "items" ? sanitizeSchemaArray(value) : sanitizeSchemaValue(value);
      continue;
    }
    if (key === "dependencies") {
      sanitized[key] = sanitizeDependencies(value);
      continue;
    }
    sanitized[key] = copyJsonValue(value);
  }
  return sanitized;
}

function isAiSdkCompatibleSchema(value: unknown): value is FlexibleSchema {
  return typeof value === "function" || (isRecord(value) && (aiSdkSchemaSymbol in value || "~standard" in value));
}

export function sanitizeModelToolSchema(value: unknown): unknown {
  if (!isAiSdkCompatibleSchema(value)) return sanitizeSchemaValue(value);

  const sourceSchema = asSchema(value);
  return jsonSchema(
    async () => sanitizeSchemaValue(await sourceSchema.jsonSchema) as Awaited<typeof sourceSchema.jsonSchema>,
    { validate: sourceSchema.validate },
  );
}

export function limitToolSetOutput<T extends Record<string, unknown>>(tools: T): T {
  const out: Record<string, unknown> = {};
  for (const [name, def] of Object.entries(tools)) {
    if (!def || typeof def !== "object") {
      out[name] = def;
      continue;
    }

    const safeDefinition = { ...(def as Record<string, unknown>) };
    if ("inputSchema" in safeDefinition) safeDefinition.inputSchema = sanitizeModelToolSchema(safeDefinition.inputSchema);
    const execute = safeDefinition.execute;
    if (typeof execute === "function") {
      const original = (execute as (...args: unknown[]) => unknown).bind(def);
      safeDefinition.execute = async (...args: unknown[]) => limitToolResultValue(await original(...args));
    }
    out[name] = safeDefinition;
  }
  return out as T;
}
