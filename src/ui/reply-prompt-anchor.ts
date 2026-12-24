export type PromptMessage = { id: string; role: string; streaming?: boolean };

/**
 * Names the finished agent reply that quick replies belong to, or "" when there is none.
 * It is empty as soon as the user's own message is last, so tapping an answer closes the
 * card for good instead of letting it back in while the server starts the next turn.
 */
export function replyPromptAnchor(session: string, messages: readonly PromptMessage[]): string {
  // Notes such as "context compacted" are not part of the back and forth.
  const last = messages.filter((message) => message.role !== "system").at(-1);
  if (!last || last.role !== "assistant" || last.streaming || last.id === "pi-partial") return "";
  return JSON.stringify([session, last.id]);
}
