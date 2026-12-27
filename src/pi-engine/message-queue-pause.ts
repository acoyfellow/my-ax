import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";

/** The two points where a running turn can take a waiting message in: between steps, and as it hands over to the next turn. */
export function queuePauseExtension(pause: { betweenSteps(): Promise<void>; beforeNextTurn(): Promise<void> }) {
  return defineExtension({
    name: "myax.message-queue",
    hooks: [hook(GenerationTask, {
      afterTools: async (_assistant, _results, _api, context) => {
        if (!context.abortSignal?.aborted) await pause.betweenSteps();
        return undefined;
      },
      onYield: async (_answer, _api, context) => {
        if (!context.abortSignal?.aborted) await pause.beforeNextTurn();
        return undefined;
      },
    })],
  });
}
