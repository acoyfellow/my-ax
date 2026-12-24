import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { replyPromptAnchor } from "./reply-prompt-anchor";

const reply = { id: "pi-12", role: "assistant" };
const shown = (messages: Parameters<typeof replyPromptAnchor>[1], dismissed: string) => {
  const key = replyPromptAnchor("s1", messages);
  return key !== "" && key !== dismissed;
};

test("tapping an answer closes quick replies until the agent replies again", () => {
  assert.equal(shown([reply], ""), true);
  const dismissed = replyPromptAnchor("s1", [reply]);
  const answer = { id: "client-1", role: "user" };
  // Sent, but the server has not said the turn started: this is where the card came back.
  assert.equal(shown([reply, answer], dismissed), false);
  assert.equal(shown([reply, { ...answer, id: "pi-13" }], dismissed), false);
  assert.equal(shown([reply, answer, { id: "pi-partial", role: "assistant", streaming: true }], dismissed), false);
  assert.equal(shown([reply, answer, { id: "pi-14", role: "assistant" }], dismissed), true);
});

test("typing an answer by hand closes them too, and closing one stays closed", () => {
  assert.equal(shown([reply, { id: "client-2", role: "user" }], ""), false);
  assert.equal(shown([reply], replyPromptAnchor("s1", [reply])), false);
  assert.notEqual(replyPromptAnchor("s1", [reply]), replyPromptAnchor("s2", [reply]));
});

test("the chat ties quick replies to the reply, not to whichever message is last", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  assert.equal(chat.includes("dismissedPrompt = replyKey"), false);
  assert.match(chat, /!promptKey \|\|\s+dismissedPrompt === promptKey/);
});

test("a note after the reply neither hides quick replies nor reopens closed ones", () => {
  const note = { id: "pi-13-compaction", role: "system" };
  assert.equal(shown([reply, note], ""), true);
  assert.equal(shown([reply, note], replyPromptAnchor("s1", [reply])), false);
});
