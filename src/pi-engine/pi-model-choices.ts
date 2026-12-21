export const PI_GATEWAY_PROVIDER_ID = "myax-gateway";
export const PI_OPENAI_GATEWAY_PROVIDER_ID = "myax-gateway-openai";
export const PI_GOOGLE_GATEWAY_PROVIDER_ID = "myax-gateway-google";

export type PiModelChoice = { provider: string; id: string; label: string };

export const PI_ENGINE_MODEL_CHOICES: readonly PiModelChoice[] = [
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-opus-5-6", label: "Opus 5.6" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-sonnet-5-6", label: "Sonnet 5.6" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-opus-5-5", label: "Opus 5.5" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-opus-5", label: "Opus 5" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-sonnet-5", label: "Sonnet 5" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-fable-5-2", label: "Fable 5.2" },
  { provider: PI_GATEWAY_PROVIDER_ID, id: "claude-fable-5-1", label: "Fable 5.1" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6-astra", label: "GPT-6 Astra" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6-luna", label: "GPT-6 Luna" },
  { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6-sol", label: "GPT-6 Sol" },
  { provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, id: "gemini-4-helium", label: "Gemini 4 Helium" },
  { provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, id: "gemini-4-cobalt-m-eap", label: "Gemini 4 Cobalt M EAP" },
  { provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, id: "gemini-4-neon", label: "Gemini 4 Neon" },
  { provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
  { provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, id: "gemini-4-argon", label: "Gemini 4 Argon" },
  { provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, id: "gemini-4-carbon", label: "Gemini 4 Carbon" },
  { provider: "cloudflare", id: "@cf/moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro" },
  { provider: "cloudflare", id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash 1214" },
  { provider: "cloudflare", id: "@cf/zai-org/glm-5.3", label: "GLM 5.3" },
  { provider: "cloudflare", id: "@cf/zai-org/glm-5.3-flash", label: "GLM 5.3 Flash" },
  { provider: "cloudflare", id: "@cf/qwen/qwen3.8-27b", label: "Qwen 3.8 27B" },
  { provider: "cloudflare", id: "@cf/thinkingmachines/inkling-2-small", label: "Inkling 2 Small" },
  { provider: "cloudflare", id: "@cf/google/gemma-4-26b-a4b-it", label: "Gemma 4 26B" },
];
