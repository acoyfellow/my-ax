import assert from "node:assert/strict";
import test from "node:test";
import {
  applyImageStyle,
  buildWorkersAiImageInputs,
  isBlockedRemoteImageHost,
  resolveImageDimensions,
  resolveImageModel,
  runGenerateImage,
} from "./image-gen";
import { resolveToolResultWidget } from "./ui/tool-result-widgets";
import type { AccessIdentity } from "./auth";
import type { Env } from "./types";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const OWNER: AccessIdentity = { email: "owner@example.com", sub: "owner" };

function createMockBucket() {
  const store = new Map<string, { body: Uint8Array; contentType?: string }>();
  const bucket = {
    store,
    put: async (key: string, value: Uint8Array | ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) => {
      const body = value instanceof Uint8Array ? value : new Uint8Array(value);
      store.set(key, { body, contentType: opts?.httpMetadata?.contentType });
    },
    get: async (key: string) => {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        arrayBuffer: async () => entry.body.slice().buffer,
      };
    },
  };
  return bucket;
}

test("resolveImageModel supports aliases, raw @cf/@hf models, auto Flux 2 multipart, and edit defaults", () => {
  assert.equal(resolveImageModel().id, "@cf/black-forest-labs/flux-1-schnell");
  assert.equal(resolveImageModel(undefined, { hasInputImage: true }).id, "@cf/black-forest-labs/flux-2-klein-9b");
  assert.equal(resolveImageModel("lucid").id, "@cf/leonardo/lucid-origin");

  const customFlux2 = resolveImageModel("@cf/black-forest-labs/flux-2-pro");
  assert.equal(customFlux2.id, "@cf/black-forest-labs/flux-2-pro");
  assert.equal(customFlux2.multipart, true);
  assert.equal(customFlux2.acceptsImage, true);

  const customAny = resolveImageModel("@cf/example/future-image-v3", { multipart: true });
  assert.equal(customAny.id, "@cf/example/future-image-v3");
  assert.equal(customAny.provider, "workers-ai");
  assert.equal(customAny.multipart, true);

  const gemini = resolveImageModel("nano-banana");
  assert.equal(gemini.id, "gemini-2.5-flash-image");
  assert.equal(gemini.provider, "google");

  const customGoogle = resolveImageModel("google/gemini-3.5-flash-image");
  assert.equal(customGoogle.id, "gemini-3.5-flash-image");
  assert.equal(customGoogle.provider, "google");

  const openai = resolveImageModel("openai/gpt-image-1.5");
  assert.equal(openai.id, "gpt-image-1.5");
  assert.equal(openai.provider, "openai");

  assert.throws(() => resolveImageModel("not-a-real-model"), /Unknown image model/);
});

test("resolveImageDimensions and applyImageStyle normalize aspect ratios, bounds, and presets", () => {
  assert.deepEqual(resolveImageDimensions({ aspectRatio: "16:9" }), { width: 1344, height: 768 });
  assert.deepEqual(resolveImageDimensions({ width: 1000, height: 500 }), { width: 1008, height: 496 });
  assert.deepEqual(resolveImageDimensions({ width: 4000, height: 50 }), { width: 2048, height: 256 });
  assert.throws(() => resolveImageDimensions({ aspectRatio: "7:1" }), /Unsupported aspectRatio/);

  const styled = applyImageStyle("orange cloud", "minimal-vector");
  assert.match(styled.prompt, /orange cloud/);
  assert.match(styled.prompt, /minimalist vector/);
  assert.ok(styled.negative);
});

test("isBlockedRemoteImageHost rejects loopback, private RFC1918, metadata, and local domains", () => {
  assert.equal(isBlockedRemoteImageHost("127.0.0.1"), true);
  assert.equal(isBlockedRemoteImageHost("169.254.169.254"), true);
  assert.equal(isBlockedRemoteImageHost("10.0.0.1"), true);
  assert.equal(isBlockedRemoteImageHost("192.168.1.5"), true);
  assert.equal(isBlockedRemoteImageHost("localhost"), true);
  assert.equal(isBlockedRemoteImageHost("service.internal"), true);
  assert.equal(isBlockedRemoteImageHost("images.example.com"), false);
});

test("buildWorkersAiImageInputs formats Flux 2 multipart multi-ref and SD flat envelopes", () => {
  const flux2 = buildWorkersAiImageInputs({
    model: resolveImageModel("flux2"),
    prompt: "combine references",
    steps: 20,
    width: 1024,
    height: 1024,
    inputImages: [
      { bytes: PNG_BYTES, mime: "image/png" },
      { bytes: JPEG_BYTES, mime: "image/jpeg" },
    ],
  });
  assert.equal(flux2.modelId, "@cf/black-forest-labs/flux-2-dev");
  const mp = flux2.inputs.multipart as { body: ReadableStream; contentType: string };
  assert.ok(mp.body);
  assert.match(mp.contentType, /^multipart\/form-data; boundary=/);

  const schnell = buildWorkersAiImageInputs({
    model: resolveImageModel("flux"),
    prompt: "quick sketch",
    steps: 99,
  });
  assert.equal(schnell.inputs.steps, 8);
  assert.equal(schnell.inputs.num_steps, undefined);
});

test("runGenerateImage persists owner-scoped R2 artifact, supports source refs, and compares multiple models", async () => {
  const bucket = createMockBucket();
  const prevId = "11111111-1111-4111-8111-111111111111";
  await bucket.put(`artifacts/${OWNER.email}/${prevId}.png`, PNG_BYTES, { httpMetadata: { contentType: "image/png" } });

  const aiCalls: Array<{ model: string; inputs: Record<string, unknown> }> = [];
  const env = {
    USER_UPLOADS: bucket,
    AI: {
      run: async (model: string, inputs: Record<string, unknown>) => {
        aiCalls.push({ model, inputs });
        if (model === "@cf/black-forest-labs/flux-1-schnell") {
          return { image: Buffer.from(PNG_BYTES).toString("base64") };
        }
        return new ReadableStream({
          start(controller) {
            controller.enqueue(JPEG_BYTES);
            controller.close();
          },
        });
      },
    },
  } as unknown as Env;

  const catalog = await runGenerateImage(env, OWNER, { listModels: true });
  assert.equal(catalog.kind, "image-gen-models");

  const single = await runGenerateImage(env, OWNER, {
    prompt: "monochrome lighthouse",
    sourceImage: `/api/artifacts/${prevId}`,
    aspectRatio: "16:9",
    seed: 42,
  });
  assert.equal(single.kind, "raster-artifact");
  assert.equal(single.resolvedModel, "@cf/black-forest-labs/flux-2-klein-9b");
  assert.equal(single.mime, "image/jpeg");
  assert.match(single.src, /^\/api\/artifacts\/[0-9a-f-]+$/);
  assert.ok(bucket.store.has(`artifacts/${OWNER.email}/${single.artifactId}.jpg`));

  const widget = resolveToolResultWidget(JSON.stringify(single), "generate_image");
  assert.equal(widget?.kind, "inline-raster-image");
  if (widget?.kind === "inline-raster-image") {
    assert.equal(widget.src, single.src);
    assert.match(widget.caption ?? "", /flux2-klein/);
    assert.match(widget.caption ?? "", /1344x768/);
    assert.match(widget.caption ?? "", /seed 42/);
  }

  const batch = await runGenerateImage(env, OWNER, {
    prompt: "geometric poster",
    models: ["flux", "@cf/leonardo/lucid-origin"],
  });
  assert.equal(batch.kind, "generated-images");
  assert.equal(batch.images.length, 2);
  assert.equal(aiCalls.length, 3);

  const batchWidget = resolveToolResultWidget(JSON.stringify(batch), "generate_image");
  assert.equal(batchWidget?.kind, "generated-images");
  if (batchWidget?.kind === "generated-images") {
    assert.equal(batchWidget.images.length, 2);
    assert.ok(batchWidget.images[0]?.src?.startsWith("/api/artifacts/"));
    assert.ok(batchWidget.images[1]?.src?.startsWith("/api/artifacts/"));
  }
});

test("runGenerateImage blocks SSRF private URLs as source images", async () => {
  const bucket = createMockBucket();
  const env = {
    USER_UPLOADS: bucket,
    AI: { run: async () => ({ image: Buffer.from(PNG_BYTES).toString("base64") }) },
  } as unknown as Env;

  await assert.rejects(
    () => runGenerateImage(env, OWNER, { prompt: "edit", sourceImage: "https://127.0.0.1/secret.png" }),
    /blocked private or local host/,
  );
  await assert.rejects(
    () => runGenerateImage(env, OWNER, { prompt: "edit", sourceImage: "http://example.com/a.png" }),
    /must use https/,
  );
});

test("runGenerateImage routes Google Gemini and OpenAI image models through the configured gateway", async () => {
  const bucket = createMockBucket();
  const env = {
    USER_UPLOADS: bucket,
    LLM_GATEWAY_URL: "https://gateway.example.test/openai",
    LLM_GATEWAY_TOKEN: "test-token",
    LLM_GATEWAY_AUTH_HEADER: "cf-access-token",
  } as unknown as Env;

  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, body });
    if (url.includes("/google-ai-studio/v1beta/models/")) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from(PNG_BYTES).toString("base64") } }],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ data: [{ b64_json: Buffer.from(JPEG_BYTES).toString("base64") }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const googleRes = await runGenerateImage(
    env,
    OWNER,
    { prompt: "editorial grid", model: "nano-banana", aspectRatio: "16:9" },
    { fetchFn },
  );
  assert.equal(googleRes.kind, "raster-artifact");
  assert.equal(googleRes.resolvedModel, "gemini-2.5-flash-image");
  assert.equal(googleRes.mime, "image/png");
  assert.match(calls[0]!.url, /\/google-ai-studio\/v1beta\/models\/gemini-2\.5-flash-image:generateContent$/);

  const openaiRes = await runGenerateImage(
    env,
    OWNER,
    { prompt: "editorial grid", model: "gpt-image-1", aspectRatio: "16:9" },
    { fetchFn },
  );
  assert.equal(openaiRes.kind, "raster-artifact");
  assert.equal(openaiRes.resolvedModel, "gpt-image-1");
  assert.equal(openaiRes.mime, "image/jpeg");
  assert.match(calls[1]!.url, /\/openai\/images\/generations$/);
  assert.equal(calls[1]!.body.size, "1536x1024");
});
