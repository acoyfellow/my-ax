import { SANOTTS_TINY_VOCAB_SIZE, textToPiperPhonemeIds } from "./sanotts-g2p";

export const SANOTTS_EN_HFC_26K = {
  id: "sanotts/en-hfc-26k",
  runtime: "tiny",
  sampleRate: 24_000,
  hop: 256,
  vocabSize: SANOTTS_TINY_VOCAB_SIZE,
  modelBytes: 53_254,
  modelSha256: "66976709c89539ae4420beb34b613943cee1fdfbfddc1deb7b7376daa3977b4e",
  headerMagic: "SNT1",
  minBlobBytes: 64 + 80 * 4,
} as const;

export interface SanoTtsTinyWasmExports {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  free(ptr: number): void;
  snt_tiny_web_synthesize(
    blobPtr: number,
    blobBytes: number,
    idsPtr: number,
    nIds: number,
    lengthScale: number,
    outPtr: number,
    outCap: number,
  ): number;
}

export interface SanoTtsSynthesizer {
  readonly sampleRate: number;
  synthesizePcm(phonemeIds: Int32Array, lengthScale?: number): Float32Array;
  synthesizeWav(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null>;
}

export interface LazySanoTtsLoader {
  loadWasmExports(signal?: AbortSignal): Promise<SanoTtsTinyWasmExports>;
  loadModelBlob(signal?: AbortSignal): Promise<Uint8Array>;
  expectedSha256?: string;
  lengthScale?: number;
  maxOutputSamples?: number;
}

export function validateSanoTinyBlob(blob: Uint8Array): void {
  if (!(blob instanceof Uint8Array) || blob.byteLength < SANOTTS_EN_HFC_26K.minBlobBytes) {
    throw new Error(`Invalid sanoTTS tiny blob: expected at least ${SANOTTS_EN_HFC_26K.minBlobBytes} bytes`);
  }
  const magic = String.fromCharCode(blob[0], blob[1], blob[2], blob[3]);
  if (magic !== SANOTTS_EN_HFC_26K.headerMagic) {
    throw new Error(`Invalid sanoTTS tiny blob magic: expected ${SANOTTS_EN_HFC_26K.headerMagic}, got ${magic}`);
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function float32PcmToWav(samples: Float32Array, sampleRate = SANOTTS_EN_HFC_26K.sampleRate): ArrayBuffer {
  const byteLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + byteLength);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, byteLength, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i];
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, pcm, true);
    offset += 2;
  }
  return buffer;
}

export function createSanoTtsWasmSynthesizer(
  exports: SanoTtsTinyWasmExports,
  modelBlob: Uint8Array,
  options?: { lengthScale?: number; maxOutputSamples?: number },
): SanoTtsSynthesizer {
  validateSanoTinyBlob(modelBlob);
  const defaultLengthScale = options?.lengthScale ?? 1.0;
  const maxOutputSamples = options?.maxOutputSamples ?? SANOTTS_EN_HFC_26K.sampleRate * 30;
  const blobPtr = exports.malloc(modelBlob.byteLength);
  if (!blobPtr) {
    throw new Error("sanoTTS WASM malloc failed for model blob");
  }
  new Uint8Array(exports.memory.buffer, blobPtr, modelBlob.byteLength).set(modelBlob);

  const synthesizePcm = (phonemeIds: Int32Array, lengthScale = defaultLengthScale): Float32Array => {
    if (phonemeIds.length === 0) return new Float32Array(0);
    for (let i = 0; i < phonemeIds.length; i += 1) {
      if (phonemeIds[i] < 0 || phonemeIds[i] >= SANOTTS_EN_HFC_26K.vocabSize) {
        throw new Error(`sanoTTS phoneme id out of range: ${phonemeIds[i]}`);
      }
    }
    const idsBytes = phonemeIds.byteLength;
    const outputCap = Math.min(maxOutputSamples, Math.max(SANOTTS_EN_HFC_26K.sampleRate, phonemeIds.length * SANOTTS_EN_HFC_26K.hop * 12));
    const outBytes = outputCap * Float32Array.BYTES_PER_ELEMENT;
    const idsPtr = exports.malloc(idsBytes);
    const outPtr = exports.malloc(outBytes);
    if (!idsPtr || !outPtr) {
      if (idsPtr) exports.free(idsPtr);
      if (outPtr) exports.free(outPtr);
      throw new Error("sanoTTS WASM malloc failed for synthesis buffers");
    }
    try {
      new Int32Array(exports.memory.buffer, idsPtr, phonemeIds.length).set(phonemeIds);
      const written = exports.snt_tiny_web_synthesize(
        blobPtr,
        modelBlob.byteLength,
        idsPtr,
        phonemeIds.length,
        lengthScale,
        outPtr,
        outputCap,
      );
      if (written <= 0) return new Float32Array(0);
      const count = Math.min(written, outputCap);
      return new Float32Array(exports.memory.buffer, outPtr, count).slice();
    } finally {
      exports.free(idsPtr);
      exports.free(outPtr);
    }
  };

  return {
    sampleRate: SANOTTS_EN_HFC_26K.sampleRate,
    synthesizePcm,
    async synthesizeWav(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
      if (signal?.aborted) return null;
      const ids = textToPiperPhonemeIds(text);
      if (ids.length === 0) return null;
      const pcm = synthesizePcm(ids);
      if (signal?.aborted || pcm.length === 0) return null;
      return float32PcmToWav(pcm, SANOTTS_EN_HFC_26K.sampleRate);
    },
  };
}

export function createLazySanoTtsProvider(loader: LazySanoTtsLoader): {
  synthesize(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null>;
  reset(): void;
} {
  let pending: Promise<SanoTtsSynthesizer> | null = null;

  const ensureReady = async (signal?: AbortSignal): Promise<SanoTtsSynthesizer> => {
    if (!pending) {
      pending = (async () => {
        const [wasmExports, blob] = await Promise.all([
          loader.loadWasmExports(signal),
          loader.loadModelBlob(signal),
        ]);
        validateSanoTinyBlob(blob);
        if (loader.expectedSha256) {
          const actual = await sha256Hex(blob);
          if (actual !== loader.expectedSha256.toLowerCase()) {
            throw new Error(`sanoTTS model checksum mismatch: expected ${loader.expectedSha256}, got ${actual}`);
          }
        }
        return createSanoTtsWasmSynthesizer(wasmExports, blob, {
          lengthScale: loader.lengthScale,
          maxOutputSamples: loader.maxOutputSamples,
        });
      })().catch((err) => {
        pending = null;
        throw err;
      });
    }
    return await pending;
  };

  return {
    async synthesize(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
      if (signal?.aborted || !text.trim()) return null;
      try {
        const synth = await ensureReady(signal);
        if (signal?.aborted) return null;
        return await synth.synthesizeWav(text, signal);
      } catch {
        return null;
      }
    },
    reset() {
      pending = null;
    },
  };
}
