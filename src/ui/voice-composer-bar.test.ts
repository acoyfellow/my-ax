import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VOICE_TTS_MODELS } from "../voice-tts";
import { deriveVoiceBarPresentation, shortVoiceModelLabel } from "./voice-composer-bar";

test("deriveVoiceBarPresentation returns crisp single-word status labels and calm captions", () => {
  const listening = deriveVoiceBarPresentation({
    status: "listening",
    starting: false,
    reconnecting: false,
    piBusy: false,
    outputLevel: 0,
  });
  assert.deepEqual(listening, {
    tone: "listening",
    statusLabel: "Listening",
    caption: "Speak naturally",
    isLiveInterim: false,
  });

  const working = deriveVoiceBarPresentation({
    status: "listening",
    starting: false,
    reconnecting: false,
    piBusy: true,
    outputLevel: 0,
  });
  assert.equal(working.tone, "working");
  assert.equal(working.statusLabel, "Working");
  assert.equal(working.caption, "Listening while working");

  const speaking = deriveVoiceBarPresentation({
    status: "speaking",
    starting: false,
    reconnecting: false,
    piBusy: true,
    outputLevel: 0.2,
  });
  assert.equal(speaking.tone, "speaking");
  assert.equal(speaking.statusLabel, "Speaking");
  assert.equal(speaking.caption, "Speak anytime to interrupt");

  const thinking = deriveVoiceBarPresentation({
    status: "thinking",
    starting: false,
    reconnecting: false,
    piBusy: false,
    outputLevel: 0,
  });
  assert.equal(thinking.tone, "thinking");
  assert.equal(thinking.statusLabel, "Thinking");

  const interim = deriveVoiceBarPresentation({
    status: "listening",
    starting: false,
    reconnecting: false,
    piBusy: false,
    outputLevel: 0,
    interim: "Check the latest deploy status",
  });
  assert.equal(interim.caption, "Check the latest deploy status");
  assert.equal(interim.isLiveInterim, true);

  const mirrored = deriveVoiceBarPresentation({
    status: "listening",
    starting: false,
    reconnecting: false,
    piBusy: false,
    outputLevel: 0,
    interim: "Check the latest deploy status",
    mirrorDraftActive: true,
  });
  assert.equal(mirrored.caption, "Speak naturally");
  assert.equal(mirrored.isLiveInterim, false);

  const reconnecting = deriveVoiceBarPresentation({
    status: "idle",
    starting: false,
    reconnecting: true,
    reconnectAttempt: 2,
    maxReconnectAttempts: 4,
    piBusy: false,
    outputLevel: 0,
  });
  assert.equal(reconnecting.statusLabel, "Reconnecting");
  assert.equal(reconnecting.caption, "Attempt 2 of 4");
});

test("shortVoiceModelLabel produces compact non-clipping labels for every registered voice model", () => {
  assert.equal(shortVoiceModelLabel("openai/gpt-realtime-2.1"), "Realtime 2.1");
  assert.equal(shortVoiceModelLabel("openai/gpt-realtime-2.1-mini"), "RT 2.1 Mini");
  assert.equal(shortVoiceModelLabel("openai/gpt-live-1.2"), "Live 1.2");
  assert.equal(shortVoiceModelLabel("gemini-4-live"), "Gemini 4");
  assert.equal(shortVoiceModelLabel("sanotts/en-hfc-26k"), "sanoTTS");

  for (const model of VOICE_TTS_MODELS) {
    const short = shortVoiceModelLabel(model.id);
    assert.ok(short.length > 0 && short.length <= 14, `expected compact label for ${model.id}, got "${short}" (${short.length} chars)`);
    assert.equal(short.includes("("), false, `short label for ${model.id} must strip parentheticals`);
  }
});

test("Chat.svelte and app.css remove nested inner box border and render clean mobile-first voice bar", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");

  assert.match(chat, /data-voice-live=\{/);
  assert.match(chat, /class="voice-mode-active"/);
  assert.match(chat, /class="voice-mode-active__top"/);
  assert.match(chat, /class="voice-eq"/);
  assert.match(chat, /class="voice-model-picker"/);
  assert.match(chat, /class="voice-mode-active__interim"/);
  assert.match(css, /\.voice-mode-active\s*\{[\s\S]*?border:\s*0;/);
  assert.match(css, /\.voice-mode-active\s*\{[\s\S]*?background:\s*transparent;/);
  assert.match(css, /\.voice-mode-active__label\s*\{[\s\S]*?white-space:\s*nowrap;/);
  assert.match(css, /\.voice-mode-active__interim\s*\{[\s\S]*?font-style:\s*normal;/);
});
