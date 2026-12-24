import { checkCredentialDumpCommand, scrubSecrets } from "../secret-scrubber";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { awaitWithContext } from "@earendil-works/chord/context";
import { headWithin, spillPath } from "../tool-output-limit";

export type ChatWorkspace = {
  exec(command: string, timeoutMs: number, signal?: AbortSignal): Promise<{ stdout: string; stderr: string; exitCode: number; killedByOwner?: true; killMessage?: string }>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  listFiles(path: string): Promise<string[]>;
};

export const PI_EXEC_DEFAULT_TIMEOUT_MS = 120_000;
export const PI_EXEC_MAX_TIMEOUT_MS = 600_000;
const OUTPUT_LIMIT_CHARS = 30_000;

export function boundedExecTimeout(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0) return PI_EXEC_DEFAULT_TIMEOUT_MS;
  return Math.min(Math.floor(requested), PI_EXEC_MAX_TIMEOUT_MS);
}

export function clipToolOutput(text: string): string {
  const head = headWithin(text, { chars: OUTPUT_LIMIT_CHARS });
  if (head === text) return text;
  return `${head}\n[INCOMPLETE RESULT: ${text.length - head.length} more characters not shown]`;
}

export type SaveToolOutput = (path: string, content: string) => Promise<void>;

/** Return short output whole. Save long output whole to the chat's workspace and say where. */
export async function clipOrSaveToolOutput(text: string, toolName: string, save: SaveToolOutput | undefined, full = text): Promise<string> {
  const head = headWithin(text, { chars: OUTPUT_LIMIT_CHARS });
  if (head === text) return text;
  const hidden = text.length - head.length;
  if (!save) return clipToolOutput(text);
  const path = spillPath(toolName);
  try {
    await save(path, full);
  } catch {
    return `${clipToolOutput(text)}\n[Saving the full output failed.]`;
  }
  return `${head}\n[INCOMPLETE RESULT: ${hidden} more characters not shown here. The full output is saved at ${path} in this chat's workspace; read the rest with exec (sed -n, grep, cut) before reporting counts or "none found".]`;
}

function textResult(text: string) {
  return { output: [{ type: "text" as const, text: clipToolOutput(text) }] };
}

export function chatWorkspaceExtension(
  workspace: () => Promise<ChatWorkspace>,
  instructions: string,
  scrub: (text: string) => string = (t) => scrubSecrets(t).text,
) {
  const save: SaveToolOutput = async (path, content) => (await workspace()).writeFile(path, content);
  const savedResult = async (text: string, toolName: string) => ({ output: [{ type: "text" as const, text: await clipOrSaveToolOutput(text, toolName, save) }] });
  const exec = defineTool({
    name: "exec",
    description: "Run a shell command in this chat's own Linux workspace (home /home/user). Returns stdout, stderr and the exit code.",
    parameters: obj({
      command: str(),
      timeoutMs: opt(num()),
    }),
    execute: async (args, api, context) => {
      const guard = checkCredentialDumpCommand(args.command);
      if (guard.blocked) {
        return textResult(`exit 126\n--- stdout ---\n\n--- stderr ---\n${guard.reason ?? "Blocked by credential guard."} [rule: ${guard.rule}]`);
      }
      const result = await (await workspace()).exec(args.command, boundedExecTimeout(args.timeoutMs), context.abortSignal);
      if (result.killedByOwner || context.abortSignal?.aborted) {
        const note = result.killMessage ?? "Killed by owner (exec). Underlying process terminated. Do not automatically retry unless the owner asks.";
        api.output(`${note}\n`);
        throw new DOMException(note, "AbortError");
      }
      return savedResult(scrub(`exit ${result.exitCode}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`), "exec");
    },
  });
  const read = defineTool({
    name: "read_file",
    description: "Read a text file from this chat's workspace.",
    parameters: obj({ path: str() }),
    replay: "safe",
    execute: async (args) => savedResult(scrub(await (await workspace()).readFile(args.path)), "read_file"),
  });
  const write = defineTool({
    name: "write_file",
    description: "Write a text file in this chat's workspace, creating parent folders.",
    parameters: obj({ path: str(), content: str() }),
    replay: "safe",
    execute: async (args) => {
      await (await workspace()).writeFile(args.path, args.content);
      return textResult(`wrote ${args.content.length} characters to ${args.path}`);
    },
  });
  const list = defineTool({
    name: "list_files",
    description: "List files under a folder in this chat's workspace.",
    parameters: obj({ path: str() }),
    replay: "safe",
    execute: async (args) => savedResult((await (await workspace()).listFiles(args.path)).join("\n"), "list_files"),
  });
  return defineExtension({ name: "myax.workspace", sections: [section("myax", () => instructions)], tools: [exec, read, write, list] });
}
