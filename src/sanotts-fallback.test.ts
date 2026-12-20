import assert from "node:assert/strict";
import test from "node:test";
import {
  PIPER_BOS_ID,
  PIPER_EOS_ID,
  PIPER_PAD_ID,
  PIPER_PHONEME_ID_MAP,
  SANOTTS_TINY_VOCAB_SIZE,
  ipaToPiperPhonemeIds,
  textToPiperIpa,
  textToPiperPhonemeIds,
} from "./sanotts-g2p";
import {
  SANOTTS_EN_HFC_26K,
  createLazySanoTtsProvider,
  createSanoTtsWasmSynthesizer,
  float32PcmToWav,
  sha256Hex,
  validateSanoTinyBlob,
  type SanoTtsTinyWasmExports,
} from "./sanotts-runtime";
import { createBrowserOfflineTtsFallback } from "./ui/voice-offline-fallback";
import {
  DEFAULT_VOICE_TTS_MODEL,
  FALLBACK_VOICE_TTS_MODEL,
  SANOTTS_LOCAL_TTS_MODEL,
  SwappableWorkersAITTS,
  VOICE_TTS_MODELS,
  isLocalFallbackVoiceModel,
  sanitizeVoiceTtsConfig,
} from "./voice-tts";

function makeValidTinyBlob(size = 512): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0x53;
  bytes[1] = 0x4e;
  bytes[2] = 0x54;
  bytes[3] = 0x31;
  for (let i = 4; i < size; i += 1) {
    bytes[i] = (i * 31) & 0xff;
  }
  return bytes;
}

function makeMockTinyWasm(): {
  exports: SanoTtsTinyWasmExports;
  calls: Array<{ nIds: number; lengthScale: number; blobBytes: number }>;
  liveAllocations: Set<number>;
} {
  const memory = new WebAssembly.Memory({ initial: 32 });
  let nextOffset = 1024;
  const liveAllocations = new Set<number>();
  const calls: Array<{ nIds: number; lengthScale: number; blobBytes: number }> = [];

  const exports: SanoTtsTinyWasmExports = {
    memory,
    malloc(size: number) {
      const aligned = (nextOffset + 15) & ~15;
      const end = aligned + Math.max(16, size);
      if (end > memory.buffer.byteLength) {
        const pages = Math.ceil((end - memory.buffer.byteLength) / 65536);
        memory.grow(pages);
      }
      nextOffset = end;
      liveAllocations.add(aligned);
      return aligned;
    },
    free(ptr: number) {
      liveAllocations.delete(ptr);
    },
    snt_tiny_web_synthesize(
      _blobPtr: number,
      blobBytes: number,
      idsPtr: number,
      nIds: number,
      lengthScale: number,
      outPtr: number,
      outCap: number,
    ) {
      calls.push({ nIds, lengthScale, blobBytes });
      const ids = new Int32Array(memory.buffer, idsPtr, nIds);
      const count = Math.min(outCap, Math.max(256, ids.length * 16));
      const out = new Float32Array(memory.buffer, outPtr, count);
      for (let i = 0; i < count; i += 1) {
        out[i] = Math.sin((2 * Math.PI * 220 * i) / SANOTTS_EN_HFC_26K.sampleRate) * 0.25;
      }
      return count;
    },
  };

  return { exports, calls, liveAllocations };
}

test("MIT English G2P maps text, acronyms, numbers, diphthongs, and OOV words to valid Piper en-hfc-26k IDs", () => {
  const ipa = textToPiperIpa("The front door is unlocked. API 42 ready!");
  assert.ok(ipa.includes("ðə"), `expected lexicon match in: ${ipa}`);
  assert.ok(ipa.includes("ʌnlˈɑːkt"), `expected unlocked in: ${ipa}`);
  assert.ok(ipa.includes("fˈɔːɹɾi"), `expected 42 expanded in: ${ipa}`);

  const ids = textToPiperPhonemeIds("Deploy tiny voice 26 online, please!");
  assert.ok(ids.length > 10);
  assert.equal(ids[0], PIPER_BOS_ID);
  assert.equal(ids[1], PIPER_PAD_ID);
  assert.equal(ids[ids.length - 1], PIPER_EOS_ID);
  for (const id of ids) {
    assert.ok(id >= 0 && id < SANOTTS_TINY_VOCAB_SIZE, `phoneme id out of range: ${id}`);
  }

  const diphthongIds = ipaToPiperPhonemeIds("aɪ aʊ ɔɪ eɪ oʊ");
  assert.ok(diphthongIds.includes(PIPER_PHONEME_ID_MAP["aɪ"]));
  assert.ok(diphthongIds.includes(PIPER_PHONEME_ID_MAP["aʊ"]));
  assert.ok(diphthongIds.includes(PIPER_PHONEME_ID_MAP["ɔɪ"]));
  assert.ok(diphthongIds.includes(PIPER_PHONEME_ID_MAP["eɪ"]));
  assert.ok(diphthongIds.includes(PIPER_PHONEME_ID_MAP["oʊ"]));

  const oovIds = textToPiperPhonemeIds("hyperglider quantization");
  assert.ok(oovIds.length > 10);
  for (const id of oovIds) {
    assert.ok(id >= 0 && id < SANOTTS_TINY_VOCAB_SIZE);
  }
  assert.equal(textToPiperPhonemeIds("   ").length, 0);
});

test("validateSanoTinyBlob and float32PcmToWav enforce SNT1 header and emit valid 24 kHz WAV", () => {
  assert.doesNotThrow(() => validateSanoTinyBlob(makeValidTinyBlob()));
  assert.throws(() => validateSanoTinyBlob(new Uint8Array(10)), /at least/);
  const badMagic = makeValidTinyBlob();
  badMagic[0] = 0x58;
  assert.throws(() => validateSanoTinyBlob(badMagic), /magic/);

  const wav = float32PcmToWav(new Float32Array([-2, -0.5, 0, 0.5, 2, Number.NaN]), 24_000);
  assert.equal(wav.byteLength, 44 + 12);
  const view = new DataView(wav);
  assert.equal(new TextDecoder().decode(new Uint8Array(wav, 0, 4)), "RIFF");
  assert.equal(new TextDecoder().decode(new Uint8Array(wav, 8, 4)), "WAVE");
  assert.equal(view.getUint32(24, true), 24_000);
  assert.equal(view.getInt16(44, true), -32768);
  assert.equal(view.getInt16(52, true), 32767);
  assert.equal(view.getInt16(54, true), 0);
});

test("createLazySanoTtsProvider caches WASM + 53 KB blob, verifies SHA-256, and retries after transient load error", async () => {
  const blob = makeValidTinyBlob(SANOTTS_EN_HFC_26K.modelBytes);
  const digest = await sha256Hex(blob);
  const mock = makeMockTinyWasm();
  let wasmLoads = 0;
  let blobLoads = 0;
  let failOnce = true;

  const provider = createLazySanoTtsProvider({
    expectedSha256: digest,
    async loadWasmExports() {
      wasmLoads += 1;
      if (failOnce) {
        failOnce = false;
        throw new Error("transient asset error");
      }
      return mock.exports;
    },
    async loadModelBlob() {
      blobLoads += 1;
      return blob;
    },
  });

  assert.equal(await provider.synthesize("First attempt fails cleanly"), null);
  const firstWav = await provider.synthesize("The front door is unlocked.");
  assert.ok(firstWav && firstWav.byteLength > 44);
  assert.equal(new TextDecoder().decode(new Uint8Array(firstWav, 0, 4)), "RIFF");

  const secondWav = await provider.synthesize("Second utterance uses cached WASM and weights.");
  assert.ok(secondWav && secondWav.byteLength > 44);
  assert.equal(wasmLoads, 2);
  assert.equal(blobLoads, 2);
  assert.equal(mock.calls.length, 2);
  assert.equal(mock.calls[0].blobBytes, SANOTTS_EN_HFC_26K.modelBytes);
  assert.equal(mock.liveAllocations.size, 1);

  const directSynth = createSanoTtsWasmSynthesizer(mock.exports, blob);
  assert.equal(directSynth.sampleRate, 24_000);
});

test("SwappableWorkersAITTS registers sanotts/en-hfc-26k and activates offline fallback when cloud TTS fails", async () => {
  const model = VOICE_TTS_MODELS.find((m) => m.id === SANOTTS_LOCAL_TTS_MODEL);
  assert.ok(model);
  assert.equal(model.provider, "sanotts-local");
  assert.equal(isLocalFallbackVoiceModel(SANOTTS_LOCAL_TTS_MODEL), true);
  assert.deepEqual(sanitizeVoiceTtsConfig({ model: SANOTTS_LOCAL_TTS_MODEL, speaker: "anything" }), {
    model: SANOTTS_LOCAL_TTS_MODEL,
    speaker: "hfc",
  });

  const blob = makeValidTinyBlob();
  const mock = makeMockTinyWasm();
  const localFallback = createLazySanoTtsProvider({
    loadWasmExports: async () => mock.exports,
    loadModelBlob: async () => blob,
  });

  const aiCalls: string[] = [];
  const fetchCalls: string[] = [];
  const failingAi = {
    async run(modelId: string) {
      aiCalls.push(modelId);
      return new Response("upstream down", { status: 503 });
    },
  };
  const failingFetch = (async (url: string | URL | Request) => {
    fetchCalls.push(String(url));
    return new Response("gateway down", { status: 502 });
  }) as typeof fetch;

  const directLocalTts = new SwappableWorkersAITTS(
    failingAi,
    () => ({ model: SANOTTS_LOCAL_TTS_MODEL, speaker: "hfc" }),
    () => ({ baseURL: "https://gateway.example/openai", headers: {} }),
    failingFetch,
    false,
    localFallback,
  );
  const directAudio = await directLocalTts.synthesize("Offline local synthesis");
  assert.ok(directAudio && directAudio.byteLength > 44);
  assert.equal(aiCalls.length, 0);
  assert.equal(fetchCalls.length, 0);

  const fallbackTts = new SwappableWorkersAITTS(
    failingAi,
    () => ({ model: "openai/gpt-4o-mini-tts", speaker: "coral" }),
    () => ({ baseURL: "https://gateway.example/openai", headers: { Authorization: "Bearer test" } }),
    failingFetch,
    false,
    localFallback,
  );
  const fallbackAudio = await fallbackTts.synthesize("Gateway and Workers AI are offline");
  assert.ok(fallbackAudio && fallbackAudio.byteLength > 44);
  assert.equal(new TextDecoder().decode(new Uint8Array(fallbackAudio, 0, 4)), "RIFF");
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(aiCalls, [DEFAULT_VOICE_TTS_MODEL, FALLBACK_VOICE_TTS_MODEL]);

  const pinnedTts = new SwappableWorkersAITTS(
    failingAi,
    () => ({ model: "openai/gpt-4o-mini-tts", speaker: "coral" }),
    () => ({ baseURL: "https://gateway.example/openai", headers: {} }),
    failingFetch,
    true,
    localFallback,
  );
  assert.equal(await pinnedTts.synthesize("Pinned speaker stays silent on outage"), null);

  const abortController = new AbortController();
  abortController.abort();
  assert.equal(await fallbackTts.synthesize("Aborted before fallback", abortController.signal), null);
});

test("createBrowserOfflineTtsFallback plays local sanoTTS WAV first and degrades to speechSynthesis if unconfigured", async () => {
  const blob = makeValidTinyBlob();
  const mock = makeMockTinyWasm();
  const localProvider = createLazySanoTtsProvider({
    loadWasmExports: async () => mock.exports,
    loadModelBlob: async () => blob,
  });

  const playedWavs: number[] = [];
  const browserSpoken: string[] = [];
  const withSano = createBrowserOfflineTtsFallback({
    localProvider,
    playWav: async (wav) => {
      playedWavs.push(wav.byteLength);
    },
    speakWithBrowser: async (text) => {
      browserSpoken.push(text);
      return true;
    },
  });

  const first = await withSano.speak("Offline fallback active");
  assert.equal(first.played, true);
  assert.equal(first.engine, "sanotts-local");
  assert.ok(first.bytes > 44);
  assert.equal(playedWavs.length, 1);
  assert.equal(browserSpoken.length, 0);

  const withoutAssets = createBrowserOfflineTtsFallback({
    localProvider: { synthesize: async () => null },
    speakWithBrowser: async (text) => {
      browserSpoken.push(text);
      return true;
    },
  });
  const second = await withoutAssets.speak("Fallback to browser speech");
  assert.equal(second.played, true);
  assert.equal(second.engine, "speech-synthesis");
  assert.deepEqual(browserSpoken, ["Fallback to browser speech"]);
});
