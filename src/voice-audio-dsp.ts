export type DetectedAudioFormat = "mp3" | "wav" | "ogg" | "flac" | "pcm16" | "unknown";

export type Pcm16DspReport = {
  readonly sampleCount: number;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly rms: number;
  readonly rmsDbfs: number;
  readonly peakAbs: number;
  readonly clippingRatio: number;
  readonly zeroCrossingRate: number;
  readonly leadingSilenceMs: number;
  readonly trailingSilenceMs: number;
  readonly isSilent: boolean;
  readonly isClipped: boolean;
};

const SILENCE_THRESHOLD_DBFS = -45;
const SILENCE_FRAME_AMPLITUDE = 0.005;
const CLIP_AMPLITUDE = 0.99;

export function detectAudioFormat(bytes: Uint8Array | ArrayBuffer): DetectedAudioFormat {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength < 4) return "unknown";
  if (view[0] === 0x49 && view[1] === 0x44 && view[2] === 0x33) return "mp3";
  if (view[0] === 0xff && (view[1] & 0xe0) === 0xe0) return "mp3";
  if (
    view.byteLength >= 12
    && view[0] === 0x52 && view[1] === 0x49 && view[2] === 0x46 && view[3] === 0x46
    && view[8] === 0x57 && view[9] === 0x41 && view[10] === 0x56 && view[11] === 0x45
  ) {
    return "wav";
  }
  if (view[0] === 0x4f && view[1] === 0x67 && view[2] === 0x67 && view[3] === 0x53) return "ogg";
  if (view[0] === 0x66 && view[1] === 0x4c && view[2] === 0x61 && view[3] === 0x43) return "flac";
  if (view.byteLength >= 32 && view.byteLength % 2 === 0) return "pcm16";
  return "unknown";
}

export function extractWavPcm16(bytes: Uint8Array | ArrayBuffer): { sampleRate: number; samples: Int16Array } | null {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (detectAudioFormat(view) !== "wav" || view.byteLength < 44) return null;
  const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
  let offset = 12;
  let sampleRate = 16_000;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(view[offset], view[offset + 1], view[offset + 2], view[offset + 3]);
    const size = dv.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt " && body + 8 <= view.byteLength) {
      sampleRate = dv.getUint32(body + 4, true) || 16_000;
    } else if (id === "data") {
      dataStart = body;
      dataSize = Math.min(size, view.byteLength - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0 || dataSize < 2) return null;
  const sampleCount = Math.floor(dataSize / 2);
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = dv.getInt16(dataStart + i * 2, true);
  }
  return { sampleRate, samples };
}

export function analyzePcm16(
  input: Int16Array | Uint8Array | ArrayBuffer,
  sampleRate = 16_000,
): Pcm16DspReport {
  let samples: Int16Array;
  if (input instanceof Int16Array) {
    samples = input;
  } else {
    const view = input instanceof Uint8Array ? input : new Uint8Array(input);
    const count = Math.floor(view.byteLength / 2);
    samples = new Int16Array(count);
    const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
    for (let i = 0; i < count; i += 1) samples[i] = dv.getInt16(i * 2, true);
  }

  const sampleCount = samples.length;
  const durationMs = sampleRate > 0 ? Math.round((sampleCount / sampleRate) * 1000) : 0;
  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      sampleRate,
      durationMs: 0,
      rms: 0,
      rmsDbfs: -Infinity,
      peakAbs: 0,
      clippingRatio: 0,
      zeroCrossingRate: 0,
      leadingSilenceMs: 0,
      trailingSilenceMs: 0,
      isSilent: true,
      isClipped: false,
    };
  }

  let sumSq = 0;
  let peakAbs = 0;
  let clipped = 0;
  let crossings = 0;
  let firstActive = -1;
  let lastActive = -1;
  let prevSign = samples[0] >= 0;

  for (let i = 0; i < sampleCount; i += 1) {
    const norm = Math.max(-1, Math.min(1, samples[i] / 32768));
    const abs = Math.abs(norm);
    sumSq += norm * norm;
    if (abs > peakAbs) peakAbs = abs;
    if (abs >= CLIP_AMPLITUDE) clipped += 1;
    if (abs >= SILENCE_FRAME_AMPLITUDE) {
      if (firstActive === -1) firstActive = i;
      lastActive = i;
    }
    const sign = samples[i] >= 0;
    if (i > 0 && sign !== prevSign) crossings += 1;
    prevSign = sign;
  }

  const rms = Math.sqrt(sumSq / sampleCount);
  const rmsDbfs = rms > 1e-9 ? 20 * Math.log10(rms) : -Infinity;
  const clippingRatio = clipped / sampleCount;
  const zeroCrossingRate = sampleCount > 1 ? crossings / (sampleCount - 1) : 0;
  const leadingSilenceMs = firstActive === -1
    ? durationMs
    : Math.round((firstActive / sampleRate) * 1000);
  const trailingSilenceMs = lastActive === -1
    ? durationMs
    : Math.round(((sampleCount - 1 - lastActive) / sampleRate) * 1000);

  return {
    sampleCount,
    sampleRate,
    durationMs,
    rms,
    rmsDbfs,
    peakAbs,
    clippingRatio,
    zeroCrossingRate,
    leadingSilenceMs,
    trailingSilenceMs,
    isSilent: !Number.isFinite(rmsDbfs) || rmsDbfs < SILENCE_THRESHOLD_DBFS,
    isClipped: clippingRatio > 0.01,
  };
}

export function synthesizeSpeechLikePcm16(
  durationMs: number,
  sampleRate = 16_000,
  fundamentalHz = 185,
  amplitude = 0.35,
): Int16Array {
  const sampleCount = Math.max(0, Math.round((durationMs / 1000) * sampleRate));
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / sampleRate;
    const env = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, sampleCount - 1)));
    const syllable = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4.5 * t);
    const wave =
      0.6 * Math.sin(2 * Math.PI * fundamentalHz * t)
      + 0.28 * Math.sin(2 * Math.PI * (fundamentalHz * 2.1) * t)
      + 0.12 * Math.sin(2 * Math.PI * (fundamentalHz * 3.4) * t);
    const sample = Math.max(-0.95, Math.min(0.95, wave * env * syllable * amplitude));
    out[i] = Math.round(sample * 32767);
  }
  return out;
}

export function simulateRoomEcho(
  source: Int16Array,
  delayMs = 60,
  gainDb = -6,
  sampleRate = 16_000,
): Int16Array {
  const delaySamples = Math.max(0, Math.round((delayMs / 1000) * sampleRate));
  const linearGain = Math.pow(10, gainDb / 20);
  const out = new Int16Array(source.length + delaySamples);
  for (let i = 0; i < source.length; i += 1) {
    const val = Math.round(source[i] * linearGain);
    out[i + delaySamples] = Math.max(-32768, Math.min(32767, val));
  }
  return out;
}

export function pcm16ToArrayBuffer(samples: Int16Array): ArrayBuffer {
  const copy = new ArrayBuffer(samples.byteLength);
  new Uint8Array(copy).set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
  return copy;
}
