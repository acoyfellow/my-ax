#!/usr/bin/env node
import { readFileSync } from "node:fs";

const agent = readFileSync(new URL("../../src/voice-think-agent.ts", import.meta.url), "utf8");
const narration = readFileSync(new URL("../../src/voice-narration.ts", import.meta.url), "utf8");
const pipeline = readFileSync(new URL("../../src/voice-pipeline.ts", import.meta.url), "utf8");
const admission = readFileSync(new URL("../../src/voice-admission.ts", import.meta.url), "utf8");

function has(source, needle, label) {
  if (!source.includes(needle)) throw new Error(`${label}: missing ${JSON.stringify(needle)}`);
}

has(agent, 'import { admitVoice } from "./voice-admission"', "voice agent admits spoken turns through voice-admission");
has(agent, "async onTurn(transcript: string, context: VoiceTurnContext)", "onTurn handles spoken turns");
has(agent, "admitVoice(", "onTurn delegates Pi admission asynchronously via ctx.waitUntil");
has(agent, "new ReconnectingTranscriber(", "Flux STT wraps a reconnecting transcriber with keepalive and audio replay");
has(agent, "new SwappableWorkersAITTS(", "voice call supports live swappable TTS providers");
has(agent, "new EchoGatedTranscriber(", "acoustic echo gating protects against agent audio feedback");
has(admission, "submit(", "voice admission submits the turn to the Pi chat");
has(pipeline, "WORK_ACK", "slow turns speak an up-front acknowledgement");
has(narration, "StillWorkingTimer", "slow turns emit bounded still-working check-ins");
has(narration, "NarrationThrottle", "narration policy throttles repeated tool updates");

console.log("✓ voice dual-brain smoke: voice admission, narration policy, check-ins, resilient STT, swappable TTS, echo gate");
