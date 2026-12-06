import type { AccessIdentity } from "./auth";
import { gatewayConfig } from "./llm";
import { googleGatewayBaseUrl, googleGatewayHeaders } from "./pi-engine/gateway-models";
import type { Env } from "./types";
import { getRasterArtifact, getUploadObject } from "./uploads";

export type ImageModelProvider = "workers-ai" | "google" | "openai";

export type ImageModelSpec = {
  id: string;
  provider: ImageModelProvider;
  acceptsImage?: boolean;
  maxInputImages?: number;
  imageField?: "image" | "image_b64";
  acceptsMask?: boolean;
  defaultSteps?: number;
  maxSteps?: number;
  multipart?: boolean;
  notes?: string;
};

export const IMAGE_GEN_MODELS: Record<string, ImageModelSpec> = {
  flux: {
    id: "@cf/black-forest-labs/flux-1-schnell",
    provider: "workers-ai",
    defaultSteps: 4,
    maxSteps: 8,
    notes: "Fast, free baseline generation",
  },
  "flux-schnell": {
    id: "@cf/black-forest-labs/flux-1-schnell",
    provider: "workers-ai",
    defaultSteps: 4,
    maxSteps: 8,
    notes: "Fast, free baseline generation",
  },
  flux2: {
    id: "@cf/black-forest-labs/flux-2-dev",
    provider: "workers-ai",
    acceptsImage: true,
    maxInputImages: 4,
    imageField: "image",
    multipart: true,
    notes: "Highest quality Flux 2, supports up to 4 reference images",
  },
  "flux2-dev": {
    id: "@cf/black-forest-labs/flux-2-dev",
    provider: "workers-ai",
    acceptsImage: true,
    maxInputImages: 4,
    imageField: "image",
    multipart: true,
    notes: "Highest quality Flux 2, supports up to 4 reference images",
  },
  "flux2-klein": {
    id: "@cf/black-forest-labs/flux-2-klein-9b",
    provider: "workers-ai",
    acceptsImage: true,
    maxInputImages: 4,
    imageField: "image",
    multipart: true,
    notes: "Fast Flux 2 with up to 4 reference images",
  },
  "flux2-klein-4b": {
    id: "@cf/black-forest-labs/flux-2-klein-4b",
    provider: "workers-ai",
    acceptsImage: true,
    maxInputImages: 4,
    imageField: "image",
    multipart: true,
    notes: "Compact Flux 2 with reference image support",
  },
  lucid: {
    id: "@cf/leonardo/lucid-origin",
    provider: "workers-ai",
    notes: "Strong legible text, logos, and clean graphic layouts",
  },
  phoenix: {
    id: "@cf/leonardo/phoenix-1.0",
    provider: "workers-ai",
    notes: "Strong text rendering and rich composition",
  },
  sdxl: {
    id: "@cf/bytedance/stable-diffusion-xl-lightning",
    provider: "workers-ai",
    maxSteps: 20,
    notes: "Fast SDXL Lightning",
  },
  "sdxl-base": {
    id: "@cf/stabilityai/stable-diffusion-xl-base-1.0",
    provider: "workers-ai",
    notes: "Classic SDXL base model",
  },
  "sd15-img2img": {
    id: "@cf/runwayml/stable-diffusion-v1-5-img2img",
    provider: "workers-ai",
    acceptsImage: true,
    maxInputImages: 1,
    imageField: "image",
    notes: "SD 1.5 image-to-image transform",
  },
  "sd15-inpaint": {
    id: "@cf/runwayml/stable-diffusion-v1-5-inpainting",
    provider: "workers-ai",
    acceptsImage: true,
    maxInputImages: 1,
    imageField: "image",
    acceptsMask: true,
    notes: "SD 1.5 masked inpainting",
  },
  dreamshaper: {
    id: "@cf/lykon/dreamshaper-8-lcm",
    provider: "workers-ai",
    maxSteps: 20,
    notes: "Fast stylized LCM diffusion",
  },
  "gemini-image": {
    id: "gemini-2.5-flash-image",
    provider: "google",
    acceptsImage: true,
    maxInputImages: 4,
    notes: "Google Gemini image generation & multi-ref editing via gateway",
  },
  "nano-banana": {
    id: "gemini-2.5-flash-image",
    provider: "google",
    acceptsImage: true,
    maxInputImages: 4,
    notes: "Alias for gemini-2.5-flash-image via gateway",
  },
  "nano-banana-2": {
    id: "gemini-3.1-flash-image-preview",
    provider: "google",
    acceptsImage: true,
    maxInputImages: 4,
    notes: "Google Gemini 3.1 Flash image generation via gateway",
  },
  "gpt-image": {
    id: "gpt-image-1",
    provider: "openai",
    notes: "OpenAI gpt-image-1 via gateway",
  },
  "gpt-image-1": {
    id: "gpt-image-1",
    provider: "openai",
    notes: "OpenAI gpt-image-1 via gateway",
  },
  "dall-e-3": {
    id: "dall-e-3",
    provider: "openai",
    notes: "OpenAI DALL-E 3 via gateway",
  },
};

export const DEFAULT_IMAGE_MODEL = "flux";
export const DEFAULT_EDIT_IMAGE_MODEL = "flux2-klein";
const MAX_COMPARE_MODELS = 4;
const MAX_SOURCE_IMAGES = 4;
const MAX_SOURCE_IMAGE_BYTES = 10 * 1024 * 1024;
const RAW_WORKERS_AI_MODEL_RE = /^@(?:cf|hf)\/[a-z0-9._-]+\/[a-z0-9._-]+$/i;
const RAW_GOOGLE_MODEL_RE = /^(?:google\/)?(gemini-[a-z0-9._-]+|imagen-[a-z0-9._-]+)$/i;
const RAW_OPENAI_MODEL_RE = /^(?:openai\/)?(gpt-image-[a-z0-9._-]+|dall-e-[a-z0-9._-]+)$/i;
const PREFIXED_OPENAI_MODEL_RE = /^openai\/([a-z0-9._-]+)$/i;
const PREFIXED_GOOGLE_MODEL_RE = /^google\/([a-z0-9._-]+)$/i;
const ARTIFACT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ARTIFACT_PATH_RE = /^\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

export const IMAGE_ASPECT_RATIOS: Record<string, { width: number; height: number }> = {
  "1:1": { width: 1024, height: 1024 },
  "16:9": { width: 1344, height: 768 },
  "9:16": { width: 768, height: 1344 },
  "4:3": { width: 1152, height: 896 },
  "3:4": { width: 896, height: 1152 },
  "3:2": { width: 1216, height: 832 },
  "2:3": { width: 832, height: 1216 },
};

export const IMAGE_GEN_STYLES: Record<string, { prefix?: string; suffix?: string; negative?: string }> = {
  photo: {
    suffix: ", natural candid photograph, crisp optics, realistic lighting, high detail",
    negative: "illustration, cgi, watermark, blurry, deformed",
  },
  editorial: {
    suffix: ", clean editorial artwork, balanced composition, refined color palette, print quality",
    negative: "cluttered, low resolution, watermark, text artifacts",
  },
  "minimal-vector": {
    suffix: ", crisp minimalist vector graphic, flat clean geometry, strong negative space",
    negative: "photorealistic, noisy texture, messy background, watermark",
  },
  diagram: {
    suffix: ", clean architectural technical diagram, high contrast, sharp geometric lines, uncluttered background",
    negative: "blurry, messy, photorealistic clutter, watermark",
  },
  isometric: {
    suffix: ", clean isometric 3D illustration, soft shadows, crisp edges, no text",
  },
  lego: {
    prefix: "Photorealistic LEGO brick diorama of",
    suffix: ", studio macro photography, sharp focus, vibrant brick textures",
  },
  stylized: {
    suffix: ", stylized digital illustration, painterly, dramatic lighting",
  },
  "cloudflare-lego": {
    prefix: "A photorealistic LEGO brick scene featuring",
    suffix:
      ", iconic yellow New York City taxi built entirely out of LEGO bricks, Cloudflare logo (orange cloud) prominently displayed on the rooftop taxi sign, real NYC street background with steam and yellow-cab traffic, shot on Sony A7IV 85mm, golden hour, shallow depth of field, ultra detailed, 4k",
    negative: "blurry, low quality, cartoon, watermark, text artifacts, deformed bricks",
  },
  "nyc-realistic": {
    suffix: ", real photograph of a New York City street, yellow taxis, steam from manholes, cinematic lighting, 4k",
  },
};

export type GenerateImageArgs = {
  prompt?: string;
  negative?: string;
  model?: string;
  models?: string[];
  style?: string;
  aspectRatio?: string;
  width?: number;
  height?: number;
  steps?: number;
  guidance?: number;
  seed?: number;
  strength?: number;
  sourceImage?: string;
  sourceImages?: string[];
  maskImage?: string;
  multipart?: boolean;
  listModels?: boolean;
};

export type GeneratedImageRecord = {
  kind: "raster-artifact";
  artifactId: string;
  src: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
  bytes: number;
  model: string;
  resolvedModel: string;
  prompt: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  guidance?: number;
  style?: string;
};

export type GenerateImageResult =
  | {
      kind: "image-gen-models";
      defaultModel: string;
      defaultEditModel: string;
      models: Record<string, ImageModelSpec>;
      styles: string[];
      aspectRatios: Record<string, { width: number; height: number }>;
    }
  | GeneratedImageRecord
  | {
      kind: "generated-images";
      prompt: string;
      images: Array<GeneratedImageRecord | { model: string; resolvedModel: string; error: string }>;
    };

export function resolveImageModel(token?: string | null, options?: { hasInputImage?: boolean; multipart?: boolean }): ImageModelSpec {
  const trimmed = (token ?? "").trim();
  if (!trimmed) {
    const fallback = options?.hasInputImage ? DEFAULT_EDIT_IMAGE_MODEL : DEFAULT_IMAGE_MODEL;
    const base = IMAGE_GEN_MODELS[fallback]!;
    return options?.multipart === undefined ? base : { ...base, multipart: options.multipart };
  }
  const lower = trimmed.toLowerCase();
  const known = IMAGE_GEN_MODELS[lower];
  if (known) {
    return options?.multipart === undefined ? known : { ...known, multipart: options.multipart };
  }
  if (RAW_WORKERS_AI_MODEL_RE.test(trimmed)) {
    const isFlux2 = lower.startsWith("@cf/black-forest-labs/flux-2");
    return {
      id: trimmed,
      provider: "workers-ai",
      acceptsImage: isFlux2 || Boolean(options?.hasInputImage),
      maxInputImages: isFlux2 ? 4 : 1,
      imageField: "image",
      multipart: options?.multipart ?? isFlux2,
    };
  }
  const googleMatch = trimmed.match(RAW_GOOGLE_MODEL_RE) ?? trimmed.match(PREFIXED_GOOGLE_MODEL_RE);
  if (googleMatch) {
    return {
      id: googleMatch[1]!,
      provider: "google",
      acceptsImage: true,
      maxInputImages: 4,
    };
  }
  const openaiMatch = trimmed.match(RAW_OPENAI_MODEL_RE) ?? trimmed.match(PREFIXED_OPENAI_MODEL_RE);
  if (openaiMatch) {
    return {
      id: openaiMatch[1]!,
      provider: "openai",
    };
  }
  const aliases = Object.keys(IMAGE_GEN_MODELS).join(", ");
  throw new Error(
    `Unknown image model "${trimmed}". Use an alias (${aliases}), a Workers AI id ("@cf/vendor/model"), a Google id ("gemini-..." or "google/..."), or an OpenAI id ("gpt-image-..." or "openai/...").`,
  );
}

export function applyImageStyle(
  prompt: string,
  styleKey?: string | null,
  userNegative?: string | null,
): { prompt: string; negative?: string; appliedStyle?: string } {
  const trimmedPrompt = prompt.trim();
  const trimmedNeg = userNegative?.trim() || undefined;
  if (!styleKey?.trim()) return { prompt: trimmedPrompt, negative: trimmedNeg };
  const key = styleKey.trim().toLowerCase();
  const preset = IMAGE_GEN_STYLES[key];
  if (!preset) return { prompt: trimmedPrompt, negative: trimmedNeg };
  const combined = [preset.prefix, trimmedPrompt, preset.suffix].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  return {
    prompt: combined,
    negative: trimmedNeg ?? preset.negative,
    appliedStyle: key,
  };
}

export function resolveImageDimensions(args: { width?: number; height?: number; aspectRatio?: string }): { width?: number; height?: number } {
  const clampDim = (value: number): number => {
    const bounded = Math.min(2048, Math.max(256, Math.round(value)));
    return Math.round(bounded / 16) * 16;
  };
  if (typeof args.width === "number" && Number.isFinite(args.width) && typeof args.height === "number" && Number.isFinite(args.height)) {
    return { width: clampDim(args.width), height: clampDim(args.height) };
  }
  if (args.aspectRatio?.trim()) {
    const preset = IMAGE_ASPECT_RATIOS[args.aspectRatio.trim()];
    if (!preset) {
      throw new Error(`Unsupported aspectRatio "${args.aspectRatio}". Supported: ${Object.keys(IMAGE_ASPECT_RATIOS).join(", ")}.`);
    }
    return preset;
  }
  if (typeof args.width === "number" && Number.isFinite(args.width)) {
    const w = clampDim(args.width);
    return { width: w, height: w };
  }
  if (typeof args.height === "number" && Number.isFinite(args.height)) {
    const h = clampDim(args.height);
    return { width: h, height: h };
  }
  return {};
}

export function sniffGeneratedImageType(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function extForMime(mime: "image/png" | "image/jpeg" | "image/webp"): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  return "png";
}

function arrayBufferToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(bin);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.includes(",") ? b64.split(",", 2)[1]! : b64;
  const bin = atob(clean.replace(/[\r\n\s]/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function isBlockedRemoteImageHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("::ffff:")) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

async function readBoundedImageResponse(response: Response): Promise<Uint8Array> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType && !contentType.toLowerCase().startsWith("image/")) {
    throw new Error(`Source image URL returned non-image content-type "${contentType}"`);
  }
  const declaredSize = Number(response.headers.get("content-length") ?? "0");
  if (declaredSize > MAX_SOURCE_IMAGE_BYTES) throw new Error("Source image must be 10 MB or smaller");
  if (!response.body) throw new Error("Source image response has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_SOURCE_IMAGE_BYTES) throw new Error("Source image must be 10 MB or smaller");
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (!sniffGeneratedImageType(out)) throw new Error("Source image must be PNG, JPEG, or WebP");
  return out;
}

async function loadSourceImageBytes(
  env: Env,
  identity: AccessIdentity,
  ref: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; mime: "image/png" | "image/jpeg" | "image/webp" }> {
  const trimmed = ref.trim();
  if (!trimmed) throw new Error("Source image reference cannot be empty");

  const artifactPathMatch = trimmed.match(ARTIFACT_PATH_RE);
  const artifactId = artifactPathMatch ? artifactPathMatch[1]! : ARTIFACT_UUID_RE.test(trimmed) ? trimmed : null;
  if (artifactId) {
    const obj = await getRasterArtifact(env, identity, artifactId);
    if (!obj) throw new Error(`Artifact image not found: ${artifactId}`);
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const mime = sniffGeneratedImageType(bytes);
    if (!mime) throw new Error(`Artifact ${artifactId} is not a supported PNG, JPEG, or WebP image`);
    return { bytes, mime };
  }

  const uploadKey = trimmed.startsWith("/api/uploads/")
    ? decodeURIComponent(trimmed.slice("/api/uploads/".length))
    : trimmed.startsWith("uploads/")
      ? trimmed
      : null;
  if (uploadKey) {
    const obj = await getUploadObject(env, identity, uploadKey);
    if (!obj) throw new Error(`Uploaded image not found: ${uploadKey}`);
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const mime = sniffGeneratedImageType(bytes);
    if (!mime) throw new Error(`Uploaded file ${uploadKey} is not a supported PNG, JPEG, or WebP image`);
    return { bytes, mime };
  }

  let target: URL;
  try {
    target = new URL(trimmed);
  } catch {
    throw new Error(`Invalid source image reference "${trimmed}". Pass an artifact id, /api/artifacts/<id>, uploads/<owner>/..., or an https:// URL.`);
  }
  if (target.protocol !== "https:") throw new Error("Remote source image URL must use https://");
  if (isBlockedRemoteImageHost(target.hostname)) throw new Error("Remote source image URL points to a blocked private or local host");
  const response = await fetchFn(target.toString(), { redirect: "follow" });
  if (!response.ok) throw new Error(`Failed to fetch source image (${response.status})`);
  const finalUrl = response.url ? new URL(response.url) : target;
  if (finalUrl.protocol !== "https:" || isBlockedRemoteImageHost(finalUrl.hostname)) {
    throw new Error("Remote source image redirect target is blocked");
  }
  const bytes = await readBoundedImageResponse(response);
  const mime = sniffGeneratedImageType(bytes)!;
  return { bytes, mime };
}

export type BuiltAiImageRequest = {
  modelId: string;
  inputs: Record<string, unknown>;
  steps?: number;
};

export function buildWorkersAiImageInputs(params: {
  model: ImageModelSpec;
  prompt: string;
  negative?: string;
  seed?: number;
  steps?: number;
  guidance?: number;
  width?: number;
  height?: number;
  strength?: number;
  inputImages?: Array<{ bytes: Uint8Array; mime: "image/png" | "image/jpeg" | "image/webp" }>;
  maskImage?: { bytes: Uint8Array; mime: "image/png" | "image/jpeg" | "image/webp" } | null;
}): BuiltAiImageRequest {
  const { model } = params;
  const requestedSteps = params.steps ?? model.defaultSteps;
  const clampedSteps =
    requestedSteps !== undefined && Number.isFinite(requestedSteps)
      ? Math.max(1, Math.min(model.maxSteps ?? 50, Math.round(requestedSteps)))
      : undefined;

  if (model.multipart) {
    const form = new FormData();
    form.append("prompt", params.prompt);
    if (params.negative) form.append("negative_prompt", params.negative);
    if (params.seed !== undefined && Number.isFinite(params.seed)) form.append("seed", String(Math.round(params.seed)));
    if (clampedSteps !== undefined) form.append("steps", String(clampedSteps));
    if (params.guidance !== undefined && Number.isFinite(params.guidance)) form.append("guidance", String(params.guidance));
    if (params.width !== undefined) form.append("width", String(params.width));
    if (params.height !== undefined) form.append("height", String(params.height));
    const maxRefs = model.maxInputImages ?? 4;
    const refs = (params.inputImages ?? []).slice(0, maxRefs);
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i]!;
      const ext = extForMime(ref.mime);
      form.append(`input_image_${i}`, new Blob([ref.bytes as BlobPart], { type: ref.mime }), `input_${i}.${ext}`);
    }
    const serialized = new Response(form);
    return {
      modelId: model.id,
      steps: clampedSteps,
      inputs: {
        multipart: {
          body: serialized.body,
          contentType: serialized.headers.get("content-type"),
        },
      },
    };
  }

  const inputs: Record<string, unknown> = { prompt: params.prompt };
  const isFluxSchnell = model.id === "@cf/black-forest-labs/flux-1-schnell";
  if (params.negative && !isFluxSchnell) inputs.negative_prompt = params.negative;
  if (params.seed !== undefined && Number.isFinite(params.seed)) inputs.seed = Math.round(params.seed);
  if (clampedSteps !== undefined) {
    if (isFluxSchnell) inputs.steps = clampedSteps;
    else inputs.num_steps = clampedSteps;
  }
  if (params.guidance !== undefined && Number.isFinite(params.guidance) && !isFluxSchnell) inputs.guidance = params.guidance;
  if (params.width !== undefined && !isFluxSchnell) inputs.width = params.width;
  if (params.height !== undefined && !isFluxSchnell) inputs.height = params.height;
  if (params.strength !== undefined && Number.isFinite(params.strength) && !isFluxSchnell) {
    inputs.strength = Math.min(1, Math.max(0, params.strength));
  }
  const firstRef = params.inputImages?.[0];
  if (firstRef && model.acceptsImage) {
    const field = model.imageField ?? "image";
    inputs[field] = field === "image_b64" ? arrayBufferToBase64(firstRef.bytes) : Array.from(firstRef.bytes);
  }
  if (params.maskImage && model.acceptsMask) {
    inputs.mask = Array.from(params.maskImage.bytes);
  }
  return { modelId: model.id, steps: clampedSteps, inputs };
}

async function extractAiImageBytes(result: unknown): Promise<Uint8Array> {
  if (result && typeof result === "object" && "image" in result && typeof (result as { image?: unknown }).image === "string") {
    return base64ToUint8Array((result as { image: string }).image);
  }
  if (result instanceof ReadableStream) {
    return new Uint8Array(await new Response(result).arrayBuffer());
  }
  if (result instanceof Uint8Array) {
    return result;
  }
  if (result && typeof result === "object" && "byteLength" in result && typeof (result as { byteLength?: unknown }).byteLength === "number") {
    return new Uint8Array(result as ArrayBuffer);
  }
  throw new Error(`Unexpected Workers AI image response type: ${typeof result}`);
}

async function persistGeneratedArtifact(
  env: Env,
  identity: AccessIdentity,
  bytes: Uint8Array,
  meta: {
    model: string;
    resolvedModel: string;
    prompt: string;
    width?: number;
    height?: number;
    seed?: number;
    steps?: number;
    guidance?: number;
    style?: string;
  },
): Promise<GeneratedImageRecord> {
  const mime = sniffGeneratedImageType(bytes);
  if (!mime) throw new Error("Workers AI returned bytes that are not a valid PNG, JPEG, or WebP image");
  const bucket = (env as Env & { USER_UPLOADS?: R2Bucket }).USER_UPLOADS;
  if (!bucket) throw new Error("USER_UPLOADS R2 binding is not configured");
  const artifactId = crypto.randomUUID();
  const ext = extForMime(mime);
  const key = `artifacts/${identity.email.toLowerCase()}/${artifactId}.${ext}`;
  await bucket.put(key, bytes, {
    httpMetadata: { contentType: mime },
    customMetadata: {
      owner: identity.email.toLowerCase(),
      kind: "generated-image",
      model: meta.resolvedModel,
    },
  });
  return {
    kind: "raster-artifact",
    artifactId,
    src: `/api/artifacts/${artifactId}`,
    mime,
    bytes: bytes.length,
    model: meta.model,
    resolvedModel: meta.resolvedModel,
    prompt: meta.prompt,
    width: meta.width,
    height: meta.height,
    seed: meta.seed,
    steps: meta.steps,
    guidance: meta.guidance,
    style: meta.style,
  };
}

async function generateViaGoogleGateway(
  env: Env,
  modelId: string,
  params: {
    prompt: string;
    aspectRatio?: string;
    inputImages: Array<{ bytes: Uint8Array; mime: "image/png" | "image/jpeg" | "image/webp" }>;
  },
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array> {
  const gw = gatewayConfig(env);
  const baseUrl = googleGatewayBaseUrl(gw.baseURL);
  const headers = { ...googleGatewayHeaders(gw.headers), "content-type": "application/json" };
  const parts: Array<Record<string, unknown>> = [{ text: params.prompt }];
  for (const ref of params.inputImages.slice(0, MAX_SOURCE_IMAGES)) {
    parts.push({ inlineData: { mimeType: ref.mime, data: arrayBufferToBase64(ref.bytes) } });
  }
  const generationConfig: Record<string, unknown> = { responseModalities: ["IMAGE", "TEXT"] };
  if (params.aspectRatio) {
    generationConfig.imageConfig = { aspectRatio: params.aspectRatio };
  }
  const url = `${baseUrl}/models/${encodeURIComponent(modelId)}:generateContent`;
  const response = await fetchFn(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig }),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`Google image gateway failed (${response.status}): ${detail || response.statusText}`);
  }
  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string }; inline_data?: { data?: string } }> } }>;
  };
  for (const candidate of payload.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const b64 = part.inlineData?.data ?? part.inline_data?.data;
      if (typeof b64 === "string" && b64.length > 0) return base64ToUint8Array(b64);
    }
  }
  throw new Error(`Google image model "${modelId}" returned no image data`);
}

function openaiImageSize(dims: { width?: number; height?: number }): string | undefined {
  if (!dims.width || !dims.height) return undefined;
  if (dims.width === dims.height) return "1024x1024";
  return dims.width > dims.height ? "1536x1024" : "1024x1536";
}

async function generateViaOpenAiGateway(
  env: Env,
  modelId: string,
  params: { prompt: string; width?: number; height?: number },
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array> {
  const gw = gatewayConfig(env);
  const baseUrl = gw.baseURL.replace(/\/$/, "");
  const headers = { ...gw.headers, "content-type": "application/json" };
  const body: Record<string, unknown> = {
    model: modelId,
    prompt: params.prompt,
    n: 1,
  };
  const size = openaiImageSize({ width: params.width, height: params.height });
  if (size) body.size = size;
  const response = await fetchFn(`${baseUrl}/images/generations`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`OpenAI image gateway failed (${response.status}): ${detail || response.statusText}`);
  }
  const payload = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
  const first = payload.data?.[0];
  if (first?.b64_json) return base64ToUint8Array(first.b64_json);
  if (first?.url) {
    const target = new URL(first.url);
    if (target.protocol !== "https:" || isBlockedRemoteImageHost(target.hostname)) {
      throw new Error("OpenAI image response returned a blocked URL");
    }
    const imgRes = await fetchFn(target.toString());
    if (!imgRes.ok) throw new Error(`Failed to fetch OpenAI generated image (${imgRes.status})`);
    return readBoundedImageResponse(imgRes);
  }
  throw new Error(`OpenAI image model "${modelId}" returned no image data`);
}

export async function runGenerateImage(
  env: Env,
  identity: AccessIdentity,
  args: GenerateImageArgs,
  deps?: { fetchFn?: typeof fetch },
): Promise<GenerateImageResult> {
  if (args.listModels) {
    return {
      kind: "image-gen-models",
      defaultModel: DEFAULT_IMAGE_MODEL,
      defaultEditModel: DEFAULT_EDIT_IMAGE_MODEL,
      models: IMAGE_GEN_MODELS,
      styles: Object.keys(IMAGE_GEN_STYLES),
      aspectRatios: IMAGE_ASPECT_RATIOS,
    };
  }

  const rawPrompt = (args.prompt ?? "").trim();
  if (!rawPrompt) throw new Error("prompt is required (or pass listModels: true to inspect available models)");

  const refList = [
    ...(args.sourceImage ? [args.sourceImage] : []),
    ...(Array.isArray(args.sourceImages) ? args.sourceImages : []),
  ]
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, MAX_SOURCE_IMAGES);

  const inputImages = await Promise.all(
    refList.map((ref) => loadSourceImageBytes(env, identity, ref, deps?.fetchFn)),
  );
  const maskImage = args.maskImage?.trim()
    ? await loadSourceImageBytes(env, identity, args.maskImage, deps?.fetchFn)
    : null;

  const { prompt, negative, appliedStyle } = applyImageStyle(rawPrompt, args.style, args.negative);
  const dims = resolveImageDimensions({ width: args.width, height: args.height, aspectRatio: args.aspectRatio });

  const requestedModels = Array.isArray(args.models) && args.models.length > 0
    ? args.models.map((m) => String(m).trim()).filter(Boolean)
    : [args.model?.trim() || (inputImages.length > 0 ? DEFAULT_EDIT_IMAGE_MODEL : DEFAULT_IMAGE_MODEL)];

  if (requestedModels.length > MAX_COMPARE_MODELS) {
    throw new Error(`At most ${MAX_COMPARE_MODELS} models may be compared in one call`);
  }

  const generateOne = async (requestedToken: string): Promise<GeneratedImageRecord> => {
    const spec = resolveImageModel(requestedToken, {
      hasInputImage: inputImages.length > 0,
      multipart: args.multipart,
    });
    let bytes: Uint8Array;
    let appliedSteps: number | undefined;
    if (spec.provider === "google") {
      bytes = await generateViaGoogleGateway(
        env,
        spec.id,
        { prompt, aspectRatio: args.aspectRatio, inputImages },
        deps?.fetchFn,
      );
    } else if (spec.provider === "openai") {
      bytes = await generateViaOpenAiGateway(
        env,
        spec.id,
        { prompt, width: dims.width, height: dims.height },
        deps?.fetchFn,
      );
    } else {
      if (!env.AI) throw new Error("Workers AI binding (env.AI) is not configured");
      const built = buildWorkersAiImageInputs({
        model: spec,
        prompt,
        negative,
        seed: args.seed,
        steps: args.steps,
        guidance: args.guidance,
        width: dims.width,
        height: dims.height,
        strength: args.strength,
        inputImages,
        maskImage,
      });
      appliedSteps = built.steps;
      const rawResult = await env.AI.run(built.modelId as keyof AiModels, built.inputs as never);
      bytes = await extractAiImageBytes(rawResult);
    }
    return persistGeneratedArtifact(env, identity, bytes, {
      model: requestedToken,
      resolvedModel: spec.id,
      prompt,
      width: dims.width,
      height: dims.height,
      seed: args.seed,
      steps: appliedSteps,
      guidance: args.guidance,
      style: appliedStyle,
    });
  };

  if (requestedModels.length === 1) {
    return generateOne(requestedModels[0]!);
  }

  const settled = await Promise.allSettled(requestedModels.map((token) => generateOne(token)));
  const images = settled.map((outcome, index) => {
    const token = requestedModels[index]!;
    if (outcome.status === "fulfilled") return outcome.value;
    const spec = (() => {
      try {
        return resolveImageModel(token, { hasInputImage: inputImages.length > 0, multipart: args.multipart }).id;
      } catch {
        return token;
      }
    })();
    return {
      model: token,
      resolvedModel: spec,
      error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
    };
  });

  return {
    kind: "generated-images",
    prompt,
    images,
  };
}
