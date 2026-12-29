/**
 * Handwired 16 -> 8 neural circuit for frame-0 Cosmic Aura reactions.
 *
 * Runs locally in <0.05ms on message send with zero network calls and zero
 * raw text leakage: only numeric physical/semantic channels (`CosmicPulse`)
 * are handed to Cosmic programs via `CosmicHook`.
 */

export const COSMIC_VIBES = [
  "launch",
  "fracture",
  "sonar",
  "freeze",
  "circuit",
  "warp",
  "bloom",
  "spark",
] as const;

export type CosmicVibe = (typeof COSMIC_VIBES)[number];

export interface CosmicPulse {
  vibe: CosmicVibe;
  /** Overall kinetic punch (0..1). */
  energy: number;
  /** Emotional valence (-1 crimson tension .. +1 emerald/gold euphoria). */
  valence: number;
  /** 4th-dimension spatial fold / portal intensity (0..1). */
  warp: number;
  /** Semantic color angle in degrees (0..360). */
  hue: number;
  /** Vertical impulse (-1 upward launch .. +1 heavy brake/slam). */
  gravity: number;
  /** Raw 8-neuron activation vector in COSMIC_VIBES order (each 0..1). */
  vec: [number, number, number, number, number, number, number, number];
}

// 16 handwired input feature encoders (each outputs 0..1)
const RE_LAUNCH = /\b(ship|deploy|launch|push|promote|release|rollout|live|prod|proceed|go ahead|let'?s go|send it)\b/i;
const RE_BUG = /\b(bug|broken|error|fail|failed|crash|hang|hangs|stall|stuck|revert|rollback|502|500|404|not legible|doesn'?t work|isn'?t)\b/i;
const RE_STOP = /\b(stop|halt|abort|hold|pause|cancel|freeze|wait|don'?t|never)\b/i;
const RE_QUESTION = /\?|\b(why|how|what|where|when|who|which|status report|can you figure|idk)\b/i;
const RE_CODE = /```|\b(ts|tsx|js|mjs|sql|css|html|json|diff|patch|git|repo|worker|wasm|pty|ws|api|nn|neural|circuit|handwired|alchemy|wrangler|svelte|effect)\b/i;
const RE_WARP = /\b(4th dimension|4d|dimension|cosmic|aura|portal|tesseract|hypercube|warp|outworld|raiders|robots|world|universe|reality|scene|react)\b/i;
const RE_BLOOM = /\b(yes|approve|approved|awesome|fantastic|love|nice|great|clean|perfect|boom|woohoo|thanks|thank you|good|tidy|crisp)\b/i;
const RE_CLEAN = /\b(clean|cleanup|audit|security|hygiene|prune|housekeeping|sanity|verify|hillclimb|proof)\b/i;
const RE_URGENT = /!{1,}|\b(now|asap|immediately|urgent|critical|fast|quick)\b/i;
const RE_NEG = /\b(no|nope|not|never|off|bad|ugly|annoying|wrong)\b/i;
const RE_CREATE = /\b(build|create|make|wire|add|design|draft|upgrade|improve)\b/i;
const RE_FIRE = /\b(fireworks|spark|explode|blast|boom|ignite|surge|pulse)\b/i;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function hitScore(text: string, re: RegExp): number {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  let count = 0;
  while (g.exec(text) !== null && count < 4) count++;
  return count === 0 ? 0 : clamp01(0.55 + (count - 1) * 0.22);
}

/**
 * Layer 1: Encode raw prompt text into 16 bounded [0..1] features.
 * [0:launch, 1:bug, 2:stop, 3:question, 4:code, 5:warp, 6:bloom, 7:clean,
 *  8:urgent, 9:neg, 10:create, 11:fire, 12:lenNorm, 13:capsRatio, 14:exclaim, 15:qMarks]
 */
export function encodeCosmicFeatures(raw: string): Float32Array {
  const text = (raw || "").trim();
  const f = new Float32Array(16);
  if (!text) return f;

  f[0] = hitScore(text, RE_LAUNCH);
  f[1] = hitScore(text, RE_BUG);
  f[2] = hitScore(text, RE_STOP);
  f[3] = hitScore(text, RE_QUESTION);
  f[4] = hitScore(text, RE_CODE);
  f[5] = hitScore(text, RE_WARP);
  f[6] = hitScore(text, RE_BLOOM);
  f[7] = hitScore(text, RE_CLEAN);
  f[8] = hitScore(text, RE_URGENT);
  f[9] = hitScore(text, RE_NEG);
  f[10] = hitScore(text, RE_CREATE);
  f[11] = hitScore(text, RE_FIRE);
  f[12] = clamp01(text.length / 260);

  const letters = text.match(/[A-Za-z]/g);
  const uppers = text.match(/[A-Z]/g);
  f[13] = letters && letters.length >= 4 ? clamp01(((uppers?.length ?? 0) / letters.length - 0.25) * 1.6) : 0;
  f[14] = clamp01((text.match(/!/g)?.length ?? 0) * 0.45);
  f[15] = clamp01((text.match(/\?/g)?.length ?? 0) * 0.6);
  return f;
}

/**
 * Layer 2: Handwired 8x16 synaptic weight matrix (row = output vibe neuron, col = input feature).
 * Rows: [launch, fracture, sonar, freeze, circuit, warp, bloom, spark]
 */
const W: readonly (readonly number[])[] = [
  // 0: launch   (ship/deploy + create + urgent + bloom - stop - bug)
  [1.35, -0.35, -0.65, -0.15, 0.15, 0.15, 0.32, 0.20, 0.38, -0.30, 0.35, 0.30, 0.10, 0.20, 0.25, -0.10],
  // 1: fracture (bug/crash + neg + urgent + caps - bloom)
  [-0.20, 1.45, 0.10, 0.10, 0.15, 0.15, -0.45, 0.05, 0.30, 0.45, -0.10, 0.10, 0.12, 0.35, 0.25, 0.10],
  // 2: sonar    (question + qMarks + clean + len - launch - stop)
  [-0.20, 0.15, 0.05, 1.25, 0.10, 0.10, -0.05, 0.35, -0.10, 0.05, 0.05, -0.10, 0.15, -0.10, -0.15, 0.75],
  // 3: freeze   (stop + neg + urgent - launch - bloom)
  [-0.55, 0.20, 1.45, -0.05, -0.10, -0.10, -0.40, 0.05, 0.25, 0.35, -0.25, -0.25, -0.05, 0.25, 0.15, -0.05],
  // 4: circuit  (code + create + clean + len)
  [0.10, 0.15, -0.10, 0.10, 1.28, 0.22, 0.05, 0.38, 0.05, -0.05, 0.42, 0.05, 0.20, 0.05, 0.00, 0.05],
  // 5: warp     (4d/cosmic/portal + fire + create + urgent)
  [0.15, 0.05, -0.15, 0.05, 0.20, 1.48, 0.15, -0.05, 0.22, -0.10, 0.25, 0.48, 0.12, 0.15, 0.22, 0.05],
  // 6: bloom    (approve/love/nice + clean + fire - bug - neg - stop)
  [0.25, -0.55, -0.55, -0.10, 0.00, 0.18, 1.32, 0.22, 0.18, -0.60, 0.15, 0.45, 0.08, 0.12, 0.28, -0.10],
  // 7: spark    (baseline fallback + fire + create + len)
  [0.20, 0.15, 0.10, 0.15, 0.18, 0.20, 0.22, 0.15, 0.25, 0.10, 0.25, 0.55, 0.32, 0.20, 0.25, 0.10],
];

const BIAS = [-0.08, -0.08, -0.06, -0.08, -0.06, -0.06, -0.08, 0.24] as const;

const VIBE_HUE: Record<CosmicVibe, number> = {
  launch: 42,    // solar gold-amber
  fracture: 4,   // crimson rift
  sonar: 196,    // cyan radar
  freeze: 214,   // glacier blue
  circuit: 152,  // emerald trace
  warp: 278,     // hypercube violet-magenta
  bloom: 34,     // warm firework gold
  spark: 28,     // ember orange
};

const VIBE_GRAVITY: Record<CosmicVibe, number> = {
  launch: -0.9,
  fracture: 0.35,
  sonar: 0.0,
  freeze: 0.95,
  circuit: 0.0,
  warp: -0.25,
  bloom: -0.55,
  spark: -0.35,
};

/** Evaluate the handwired 16->8 circuit on a sent message. Never returns raw text. */
export function evaluateCosmicCircuit(text: string): CosmicPulse {
  const f = encodeCosmicFeatures(text);
  const raw = new Float32Array(8);
  let maxAct = 0;
  let winner = 7; // spark default

  for (let i = 0; i < 8; i++) {
    let sum = BIAS[i];
    const row = W[i];
    for (let j = 0; j < 16; j++) sum += row[j] * f[j];
    const act = sum > 0 ? Math.tanh(sum) : 0;
    raw[i] = act;
    if (act > maxAct) {
      maxAct = act;
      winner = i;
    }
  }

  // Mild lateral inhibition sharpens the winning physical driver while keeping secondary harmonics alive.
  const vec = Array.from(raw, (v, i) =>
    Number((i === winner ? v : clamp01(v - maxAct * 0.22)).toFixed(3)),
  ) as CosmicPulse["vec"];

  const vibe = COSMIC_VIBES[winner];
  const energy = Number(clamp01(0.35 + maxAct * 0.45 + f[8] * 0.15 + f[13] * 0.15 + f[14] * 0.12 + f[12] * 0.12).toFixed(3));
  const pos = vec[0] + vec[6] + vec[5] * 0.5 + vec[4] * 0.35;
  const neg = vec[1] + vec[3] * 0.8 + f[9] * 0.4;
  const valence = Number(Math.max(-1, Math.min(1, (pos - neg) / Math.max(0.6, pos + neg))).toFixed(3));
  const warp = Number(clamp01(vec[5] * 0.85 + vec[1] * 0.45 + vec[4] * 0.35 + energy * 0.25).toFixed(3));
  const hue = VIBE_HUE[vibe];
  const gravity = Number(Math.max(-1, Math.min(1, VIBE_GRAVITY[vibe] * (0.65 + energy * 0.35))).toFixed(3));

  return { vibe, energy, valence, warp, hue, gravity, vec };
}
