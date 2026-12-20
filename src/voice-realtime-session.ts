export function buildRealtimeSessionUpdate(voice: string) {
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions:
        "You are My Agent Experience, a concise, sharp voice partner. Reply naturally in short spoken sentences. Whenever the user asks you to inspect files, run tools, check sessions, search the web, control a paired machine, or do real work, call the ask_agent tool with their request and then summarize its result cleanly.",
      audio: {
        input: {
          transcription: { model: "gpt-4o-mini-transcribe" },
          turn_detection: { type: "server_vad" },
        },
        output: { voice },
      },
      tools: [
        {
          type: "function",
          name: "ask_agent",
          description: "Run a task or answer a question using the user's My AX agent with full workspace, MCP, web, and paired machine tools.",
          parameters: {
            type: "object",
            properties: {
              prompt: { type: "string", description: "The full request to run in the active My AX session." },
            },
            required: ["prompt"],
          },
        },
      ],
    },
  };
}
