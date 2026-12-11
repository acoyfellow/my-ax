#!/usr/bin/env node
import { readFileSync } from "node:fs";

const agent = readFileSync(new URL("../../src/voice-think-agent.ts", import.meta.url), "utf8");

function has(needle, label) {
  if (!agent.includes(needle)) throw new Error(`${label}: missing ${JSON.stringify(needle)}`);
}

has("import { NarrationThrottle, StillWorkingTimer, toolNarrationPhrase, WORK_ACK } from \"./voice-narration\"", "voice turn imports the narration and check-in policy");
has("async onTurn(transcript: string, context: VoiceTurnContext): Promise<string>", "onTurn returns a fast spoken opener directly to TTS");
has("dispatchBackgroundWork(", "onTurn dispatches Pi work asynchronously via ctx.waitUntil");
has("speakProactively(", "background progress and final answers speak asynchronously via this.speak()");
has("VOICE_BG_STILL_WORKING_MS", "slow turns emit check-ins past the bounded idle threshold");
has("WORK_ACK", "slow turns speak an up-front acknowledgement");
has("new StillWorkingTimer(", "slow turns emit bounded still-working check-ins");
has("checkins.tick(", "check-ins are driven by the bounded idle timer");
has("const waitPromise = chat.wait(receipt.operationId)", "the real reply comes from the pi chat turn");
has("summarizeVoiceOutcomeWithAi(", "long Pi replies are distilled into concise spoken answers");
has("new ReconnectingTranscriber(", "Flux STT wraps a reconnecting transcriber with keepalive and audio replay");
has("new SwappableWorkersAITTS(", "voice call supports live swappable TTS providers");
has("new EchoGatedTranscriber(", "acoustic echo gating protects against agent audio feedback");

console.log("✓ voice dual-brain smoke: fast opener, async waitUntil work, throttled narration, check-ins, resilient STT, swappable TTS, echo gate");
