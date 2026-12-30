export interface S0VoiceModule {
  speak(text: string, opts?: Record<string, unknown>): Promise<unknown>;
  stop(): void;
}

const S0_VOICE_URL = "/static/s0-voice.js";

let modulePromise: Promise<S0VoiceModule> | null = null;
let loadedModule: S0VoiceModule | null = null;
let activeController: AbortController | null = null;

/** Lazy-load the self-contained 271 KB s0-voice ESM module on first use (0 bytes initial bundle). */
export async function loadS0Voice(
  importer?: (url: string) => Promise<S0VoiceModule>,
): Promise<S0VoiceModule> {
  if (loadedModule) return loadedModule;
  if (!modulePromise) {
    const load = importer ?? ((url: string) => import(/* @vite-ignore */ url) as Promise<S0VoiceModule>);
    modulePromise = load(S0_VOICE_URL)
      .then((mod) => {
        loadedModule = mod;
        return mod;
      })
      .catch((err) => {
        modulePromise = null;
        throw err;
      });
  }
  return modulePromise;
}

/** Instant synchronous barge-in stop (no await needed). */
export function stopS0Voice(): void {
  activeController?.abort();
  activeController = null;
  try {
    loadedModule?.stop();
  } catch {
    // ignore stop errors when audio context is closed
  }
}

/** Speak text locally via s0-voice (<50 ms first-audio, $0, offline) with AbortSignal barge-in. */
export async function speakS0Voice(
  text: string,
  options: { signal?: AbortSignal; importer?: (url: string) => Promise<S0VoiceModule> } = {},
): Promise<boolean> {
  const clean = text.replace(/```[\s\S]*?```/g, " code block ").replace(/\s+/g, " ").trim();
  if (!clean || options.signal?.aborted) return false;
  stopS0Voice();
  const controller = new AbortController();
  activeController = controller;
  const onAbort = () => {
    controller.abort();
    try {
      loadedModule?.stop();
    } catch {}
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const mod = await loadS0Voice(options.importer);
    if (controller.signal.aborted) return false;
    mod.stop();
    await mod.speak(clean);
    return !controller.signal.aborted;
  } catch {
    return false;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    if (activeController === controller) activeController = null;
  }
}

export function resetS0VoiceForTest(): void {
  stopS0Voice();
  modulePromise = null;
  loadedModule = null;
}
