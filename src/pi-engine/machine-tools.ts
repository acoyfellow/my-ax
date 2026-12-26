import { scrubSecrets } from "../secret-scrubber";
import { map, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { awaitWithContext } from "@earendil-works/chord/context";
import { clipOrSaveToolOutput, type SaveToolOutput } from "./workspace-tools";
import { toolImageBlocks } from "./tool-images";

/**
 * My Machine for Pi engine chats.
 *
 * Old-engine (Think) chats reach the user's connected machine (machinectl
 * companion, including the cmux / Pi session controls) through
 * machinectl_call and machinectl_code. Pi engine chats only had the chat
 * sandbox tools, so since new chats moved to the Pi engine (#316) the agent
 * could not see or steer a local cmux Pi session at all. This extension gives
 * Pi chats the same two tools, backed by the same implementation.
 */
export type MachineToolRunner = {
  call(args: { tool: string; arguments?: Record<string, unknown>; machine?: string }, signal?: AbortSignal): Promise<string>;
  code(args: { code: string; machine?: string }, signal?: AbortSignal): Promise<string>;
};

export const PI_MACHINE_INSTRUCTIONS = [
  "My Machine: when the user asks about their own computer, a terminal, cmux, or a Pi session running locally, use machinectl_call and machinectl_code. They run on the user's connected machine, not this chat's sandbox.",
  "Start with machinectl_call { tool: \"tools/list\" } to see whether a machine is connected and which tools it publishes. For cmux and Pi sessions prefer the cmux_workspace_* and cmux_pi_* tools (list, tail, prompt, steer, abort). Never claim the machine is unreachable without checking tools/list first.",
].join("\n");

const machineField = () => opt(str({ description: "Which machine to use, by name or title from Settings > Connections. Leave out when only one machine is online." }));

/** Machine replies wrap their text in one line of JSON; save the text itself so it can be read by line. */
function readableMachineOutput(text: string): string {
  try {
    const parsed = JSON.parse(text) as { content?: unknown };
    return typeof parsed?.content === "string" ? parsed.content : text;
  } catch {
    return text;
  }
}

async function textResult(text: string, toolName: string, save: SaveToolOutput | undefined) {
  return { output: [{ type: "text" as const, text: await clipOrSaveToolOutput(text, toolName, save, readableMachineOutput(text)) }, ...toolImageBlocks(text)] };
}

export function machineToolsExtension(runner: () => MachineToolRunner, scrub: (text: string) => string = (t) => scrubSecrets(t).text, save?: SaveToolOutput) {
  const call = defineTool({
    name: "machinectl_call",
    description: "Discover or directly invoke a tool on the user's connected machine. Use { tool: \"tools/list\" } first to see what is connected. Core tools are shell, screenshot, mouse, keyboard and input_sequence. When published, cmux_* tools list cmux workspaces, tail Pi terminals, and prompt, steer or abort a live Pi session.",
    parameters: obj({
      tool: str({ description: "Machine tool name, or tools/list for discovery." }),
      arguments: opt(map(unknown(), { description: "Arguments for the machine tool." })),
      machine: machineField(),
    }),
    execute: async (args, api, context) => {
      const out = scrub(await runner().call(args, context.abortSignal));
      if (context.abortSignal?.aborted) {
        api.output(`${out}\n`);
        throw new DOMException(out || "Killed by owner (machinectl_call)", "AbortError");
      }
      return textResult(out, "machinectl_call", save);
    },
  });
  const code = defineTool({
    name: "machinectl_code",
    description: "Run a JavaScript async arrow function against the user's connected machine via isolated Code Mode, calling codemode.<machine_tool>(args). Use it to batch several machine calls, such as finding a cmux surface and then prompting its Pi session.",
    parameters: obj({
      code: str({ description: "JavaScript async arrow function using codemode.<machine_tool>(args)." }),
      machine: machineField(),
    }),
    execute: async (args, api, context) => {
      const out = scrub(await runner().code(args, context.abortSignal));
      if (context.abortSignal?.aborted) {
        api.output(`${out}\n`);
        throw new DOMException(out || "Killed by owner (machinectl_code)", "AbortError");
      }
      return textResult(out, "machinectl_code", save);
    },
  });
  return defineExtension({ name: "myax.machine", sections: [section("myax-machine", () => PI_MACHINE_INSTRUCTIONS)], tools: [call, code] });
}
