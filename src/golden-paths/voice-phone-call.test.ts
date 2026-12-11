import assert from "node:assert/strict";
import { test } from "node:test";
import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from "agents/voice";
import {
  analyzePcm16,
  detectAudioFormat,
  extractWavPcm16,
  pcm16ToArrayBuffer,
  simulateRoomEcho,
  synthesizeSpeechLikePcm16,
} from "../voice-audio-dsp";
import { ReconnectingTranscriber } from "../voice-reconnecting-transcriber";
import { EchoGatedTranscriber, SpokenRecord } from "../voice-echo-gate";
import { SwappableWorkersAITTS, VOICE_TTS_MODELS } from "../voice-tts";
import { matchFastVoiceCommand, routeVoiceUtterance, summarizeVoiceOutcomeWithAi } from "../voice-dual-brain";
import { derivePrimaryAction } from "../ui/composer-layout";
import { isAgentAudioActive } from "../ui/voice-half-duplex";
import { isRetryableVoiceError, nextVoiceReconnectPlan } from "../ui/voice-reconnect";
import { TappedVoiceTransport } from "../ui/tapped-voice-transport";

function buildWavFromPcm16(samples: Int16Array, sampleRate = 16_000): Uint8Array {
  const dataSize = samples.byteLength;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + dataSize, true);
  bytes.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(44 + i * 2, samples[i], true);
  }
  return bytes;
}

test("GP-10 DSP: detects MP3/WAV/OGG/PCM16 headers and measures RMS, clipping, and echo attenuation", () => {
  const speech = synthesizeSpeechLikePcm16(600, 16_000, 190, 0.38);
  const report = analyzePcm16(speech, 16_000);
  assert.equal(report.durationMs, 600);
  assert.equal(report.isSilent, false);
  assert.equal(report.isClipped, false);
  assert.ok(report.rmsDbfs > -30 && report.rmsDbfs < -5);
  assert.ok(report.peakAbs > 0.1 && report.peakAbs < 0.99);

  const silence = new Int16Array(16_000);
  const silentReport = analyzePcm16(silence, 16_000);
  assert.equal(silentReport.isSilent, true);

  const clipped = new Int16Array(1600).fill(32767);
  assert.equal(analyzePcm16(clipped, 16_000).isClipped, true);

  const echo = simulateRoomEcho(speech, 60, -6, 16_000);
  const echoReport = analyzePcm16(echo, 16_000);
  assert.ok(echoReport.durationMs >= 655);
  assert.ok(echoReport.rmsDbfs < report.rmsDbfs - 4);

  const wav = buildWavFromPcm16(speech, 16_000);
  assert.equal(detectAudioFormat(wav), "wav");
  const decoded = extractWavPcm16(wav);
  assert.ok(decoded);
  assert.equal(decoded.sampleRate, 16_000);
  assert.equal(decoded.samples.length, speech.length);

  assert.equal(detectAudioFormat(new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00])), "mp3");
  assert.equal(detectAudioFormat(new Uint8Array([0xff, 0xfb, 0x90, 0x00])), "mp3");
  assert.equal(detectAudioFormat(new Uint8Array([0x4f, 0x67, 0x67, 0x53])), "ogg");
});

test("GP-10 STT resilience: synthetic PCM stream survives mid-sentence Flux drop via ring-buffer replay", async () => {
  const speech = synthesizeSpeechLikePcm16(320, 16_000, 210, 0.35);
  const chunkA = pcm16ToArrayBuffer(speech.subarray(0, 1600));
  const chunkB = pcm16ToArrayBuffer(speech.subarray(1600, 3200));
  const chunkC = pcm16ToArrayBuffer(speech.subarray(3200));

  const receivedBySession: Array<ArrayBuffer[]> = [];
  let sessionIndex = 0;
  let firstOpts: TranscriberSessionOptions | undefined;
  const reconnectedAttempts: number[] = [];

  const inner: Transcriber = {
    createSession(options?: TranscriberSessionOptions): TranscriberSession {
      const idx = sessionIndex++;
      const chunks: ArrayBuffer[] = [];
      receivedBySession.push(chunks);
      if (idx === 0) firstOpts = options;
      return {
        waitUntilReady: () => Promise.resolve(),
        feed(chunk: ArrayBuffer) {
          chunks.push(chunk);
        },
        close() {},
      };
    },
  };

  const transcriber = new ReconnectingTranscriber(inner, {
    backoffMs: [5, 10, 20],
    keepaliveIntervalMs: 10_000,
    maxBufferedChunks: 16,
    onReconnected: (attempt) => reconnectedAttempts.push(attempt),
  });

  const errors: string[] = [];
  const session = transcriber.createSession({
    onInterim: () => {},
    onUtterance: () => {},
    onFatalError: (err) => errors.push(err.message),
  });

  await session.waitUntilReady?.();
  session.feed(chunkA);
  firstOpts?.onFatalError?.(new Error("Speech recognition connection was lost"));
  session.feed(chunkB);
  await new Promise((resolve) => setTimeout(resolve, 30));
  session.feed(chunkC);
  session.close();

  assert.equal(errors.length, 0, "transient drop under retry budget must not emit fatal error");
  assert.deepEqual(reconnectedAttempts, [1]);
  assert.equal(receivedBySession.length, 2);
  assert.equal(receivedBySession[0].length, 1);
  assert.deepEqual(new Uint8Array(receivedBySession[0][0]), new Uint8Array(chunkA));
  assert.equal(receivedBySession[1].length, 2, "chunkB fed during drop must replay before chunkC");
  assert.deepEqual(new Uint8Array(receivedBySession[1][0]), new Uint8Array(chunkB));
  assert.deepEqual(new Uint8Array(receivedBySession[1][1]), new Uint8Array(chunkC));
});

test("GP-10 Echo loop injection: room-echo of agent output triggers zero ghost turns while real barge-in passes", () => {
  const spoken = "Your deploy finished with zero errors on production";
  const agentSpeech = synthesizeSpeechLikePcm16(500, 16_000, 175, 0.4);
  const echoAudio = simulateRoomEcho(agentSpeech, 60, -6, 16_000);
  assert.equal(analyzePcm16(echoAudio, 16_000).isSilent, false);

  let innerOpts: TranscriberSessionOptions | undefined;
  const inner: Transcriber = {
    createSession(options?: TranscriberSessionOptions): TranscriberSession {
      innerOpts = options;
      return {
        waitUntilReady: () => Promise.resolve(),
        feed() {},
        close() {},
      };
    },
  };

  const utterances: string[] = [];
  const gateEvents: string[] = [];
  const record = new SpokenRecord();
  const gate = new EchoGatedTranscriber(inner, record, (event) => gateEvents.push(event));
  const session = gate.createSession({
    onInterim: () => {},
    onUtterance: (text) => utterances.push(text),
  });

  record.spoke(spoken);
  session.feed(pcm16ToArrayBuffer(echoAudio));
  innerOpts?.onUtterance?.("Your deploy finished with zero errors on production");
  assert.equal(utterances.length, 0, "echo of agent's own sentence must be suppressed");
  assert.ok(gateEvents.includes("echo-dropped"));

  innerOpts?.onUtterance?.("Check the open pull requests on my-ax");
  assert.deepEqual(utterances, ["Check the open pull requests on my-ax"]);
  session.close();
});

test("GP-10 Spock trace conformance: playback gate, reconnect budget, and single 6-state composer action hold across call lifecycle", () => {
  assert.equal(
    derivePrimaryAction({
      conn: "live",
      sendStatus: "idle",
      composerEmptyIdle: true,
      voiceActive: false,
      voiceReconnecting: false,
      voiceError: null,
      voiceErrorRetryable: true,
    }),
    "voice",
  );

  assert.equal(
    derivePrimaryAction({
      conn: "live",
      sendStatus: "idle",
      composerEmptyIdle: true,
      voiceActive: false,
      voiceReconnecting: true,
      voiceError: null,
      voiceErrorRetryable: true,
    }),
    "disabled",
  );

  const retryableDrop = isRetryableVoiceError("Speech recognition connection was lost");
  assert.equal(retryableDrop, true);
  assert.equal(
    derivePrimaryAction({
      conn: "live",
      sendStatus: "idle",
      composerEmptyIdle: true,
      voiceActive: false,
      voiceReconnecting: false,
      voiceError: "Speech recognition connection was lost",
      voiceErrorRetryable: retryableDrop,
    }),
    "retry",
  );

  const retryablePerm = isRetryableVoiceError("NotAllowedError: microphone permission denied");
  assert.equal(retryablePerm, false);
  assert.equal(
    derivePrimaryAction({
      conn: "live",
      sendStatus: "idle",
      composerEmptyIdle: true,
      voiceActive: false,
      voiceReconnecting: false,
      voiceError: "Microphone permission denied",
      voiceErrorRetryable: retryablePerm,
    }),
    "error-disabled",
  );

  assert.equal(nextVoiceReconnectPlan(0).shouldRetry, true);
  assert.equal(nextVoiceReconnectPlan(1).shouldRetry, true);
  assert.equal(nextVoiceReconnectPlan(5).shouldRetry, false);

  assert.equal(isAgentAudioActive("speaking"), true);
  assert.equal(isAgentAudioActive("thinking"), true);
  assert.equal(isAgentAudioActive("listening"), false);

  const transport = new TappedVoiceTransport({ agent: "VoiceThinkAgent", name: "test", host: "localhost" });
  assert.equal(transport.getRemainingPlaybackMs(), 0);
});

test("GP-10 Dual-brain + 6-model TTS: fast voice commands, Clef-2 routing, outcome summary, and Aura-2 fallback produce valid audio", async () => {
  assert.equal(matchFastVoiceCommand("stop", true), "stop");
  assert.equal(matchFastVoiceCommand("how's it going", true), "status");
  assert.equal(matchFastVoiceCommand("deploy my-ax to prod", false), null);

  assert.equal(VOICE_TTS_MODELS.length, 6);
  const mp3Header = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xaa, 0xbb]);
  const calls: string[] = [];
  const fakeAi = {
    async run(model: string) {
      calls.push(model);
      if (model === "@cf/cloudflare/clef-2") {
        return {
          results: {
            mode: { choice: "dispatch_work", confidence: 0.94 },
            topic: { choice: "code", confidence: 0.9 },
          },
        };
      }
      if (model === "@cf/meta/llama-3.1-8b-instruct-fast") {
        return { response: "All nine golden paths passed with zero errors." };
      }
      return new Response(mp3Header);
    },
  } as unknown as Ai;

  const route = await routeVoiceUtterance(fakeAi, "check the prod deploy and run smoke tests", false);
  assert.equal(route.intent, "dispatch_work");

  const summary = await summarizeVoiceOutcomeWithAi(
    fakeAi,
    "The deployment succeeded. Details:\n```bash\nnpm run verify\n```\nAll 9 golden paths passed with 0 errors and scout-smoke reported high_fail=0.",
  );
  assert.ok(summary.length > 0 && summary.length <= 240);

  const tts = new SwappableWorkersAITTS(fakeAi, () => ({
    model: "openai/gpt-4o-mini-tts",
    speaker: "coral",
  }));
  const audio = await tts.synthesize("Hello from GP-10");
  assert.ok(audio && audio.byteLength > 0);
  assert.equal(detectAudioFormat(audio), "mp3");
  assert.ok(calls.includes("@cf/deepgram/aura-2-en"), "OpenAI TTS without gateway must fall back to Aura-2-en");
});
