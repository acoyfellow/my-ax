# My AX

> **If you're not me, you shouldn't use this. Here be dragons.**
>
> My AX is a one-person personal AI operating environment on Cloudflare — built around my own machines, habits, taste, and Cloudflare account, with no onboarding wizard, no multi-tenant story, and no backwards-compatibility promise. Everything I put out carries dragons.
>
> I'm optimistic about where personal agents are going, and I don't buy the burning-edge hype about what's coming — which is exactly why I live inside this every day to find the real edges firsthand and harden them so we can protect ourselves. Every boundary in this repo (one Cloudflare Access identity, zero inbound ports, real `SIGKILL` stop buttons, sandboxed zero-egress artifacts, inspectable receipts) exists because I ran into the edge myself and built the guardrail.
>
> **Read the code. Steal the hardening patterns. Build your own.** Just don't expect this repo to be a finished product for anyone else.

[![Demo: the agent writes a workspace file and runs a command on a connected machine](./docs/media/my-ax-kitchen-sink.gif)](./docs/media/my-ax-kitchen-sink.mp4)

*3.4s clip: writing a workspace file and running a command on a connected machine. [Open the MP4](./docs/media/my-ax-kitchen-sink.mp4).*

---

## The Thesis

Software for one person can do things general-purpose AI products won't:

- **One identity owns everything.** Cloudflare Access is the sole trust boundary — browser sessions, **Managed OAuth + Device Flow (RFC 8628)** for CLIs, MCP clients, and headless devices, and per-owner Durable Objects. No inbound ports on any personal machine. See [SECURITY.md](./SECURITY.md).
- **The agent lives on the edge, acts everywhere.** One persistent Linux container (`/home/user`, snapshotted to R2), outbound-paired personal machines ([`machinectl`](https://github.com/acoyfellow/machinectl)), headless Cloudflare Browser Rendering, sandboxed Svelte 5 artifacts & installable PWAs, and live sidebar tile panels.
- **Voice-first or async — never babysitting a spinner.** Talk full-duplex over WebRTC (`GPT Live 1.2`, `GPT Realtime 2.1`, `Gemini 4 Live`, or Workers AI Flux + Aura-2) with live tool delegation into the active session, or walk away and return to **Check-in**, **Attention** + Web Push, **Desk**, **Runs**, and **Jobs**.
- **Every action is inspectable and actually killable.** Stop means `SIGKILL` on the container process group, cancel on the paired machine, abort on MCP/browser/child runs — and every run leaves a receipt.
- **Design system as an agent skill.** Warm Linen (`#f3f1ec`) & Obsidian (`#151514`), self-hosted Inter + Obel Mono, live `/brand` reference, and `/brand/skill.md` so the agent ships new UI in the same visual language.

---

## Where The Agent Acts

| Surface | Mechanism | Isolation & Authority | What comes back |
|---|---|---|---|
| **Persistent Sandbox** | Container `/home/user`, snapshotted to R2 | Isolated per owner; survives without a laptop | Files, stdout/stderr, process state |
| **Connected Machines** | Outbound companion ([`machinectl`](https://github.com/acoyfellow/machinectl)), targeted by `machine` | Runs as the OS user you pick; zero inbound ports; Managed OAuth device login | Exact command, output, live cancel |
| **Public Web** | `browser_open` in Cloudflare Browser Rendering | Public HTTP(S) only; no local browser cookies | Rendered title, text, rrweb replay |
| **Live UI (`page.*`)** | Chat WebSocket | Only while the chat tab is open | Sessions, health, transcript tail |
| **Artifacts & PWAs** | `create_svelte_artifact` + `/apps/:id` | Sandboxed iframe, self-hosted Svelte 5 runtime (`connect-src 'none'`), zero CDN | Interactive widget or home-screen PWA |
| **Sidebar Tile Panels** | `set_tile_panel`, `update_tile_state`, `read_tile_panel` | Sandboxed Svelte 5 micro-panel per pinned tile | Live mini-dashboards in the sidebar |

---

## What's Inside

- **Frontier + Workers AI catalog.** Routes across Anthropic (`Opus/Sonnet/Haiku 5.5`, `Fable 5.2`), OpenAI (`GPT-6.3 Astra`, `Sol`, `Terra`), Google (`Gemini 4 Helium`, `Cobalt`, `Neon`, `Hydrogen`, `Argon`, `Carbon`), and Workers AI (`Kimi K3.1 Pro`, `DeepSeek V4.1`, `GLM 5.3`, `Qwen 3.8`, `Inkling 2`, `Gemma 4`).
- **Live voice modes.** Switch directly in the voice bar between **OpenAI Realtime WebRTC** (`GPT Live 1.2`, `GPT Realtime 2.1`, `GPT Realtime 2.1 Mini` — server-side SDP exchange behind Access + `ask_agent` bridge into the Pi session) and **Standard voice** (`Gemini 4 Live`, OpenAI TTS, Workers AI Flux + Aura-2/MeloTTS + fast front-layer openers).
- **Async owner loop.** **Check-in** (`GET /api/check-in` or MCP `my_ax_check_in`), **Attention** (`/attention` + Web Push), **Desk** (`/?action=desk`), **Runs** (`/runs`), **Jobs** (`/jobs`), and human-in-the-loop `ask_user` approvals.
- **Per-agent settings & HTTP hooks.** Pin model, reasoning effort, instructions, or fast front-layer narration per chat; mint scoped 1-way HTTP hooks (`/api/hook/:hookId/message` + SSE, Access-verified, compatible with Managed OAuth via `X-MyAx-Hook-Token`).
- **Parallel delegation & reusable procedures.** Fan out up to 1,000 read-only child tasks in one call, schedule native D1-backed recurring jobs, and promote proven `work_code` scripts into owner-approved reusable tools.
- **MCP + Terminal CLI.** Connect external MCP servers in Settings, expose My AX itself over Streamable HTTP MCP (`/api/mcp`) with a lock-safe Managed OAuth + Device Flow stdio proxy (`scripts/my-ax-mcp-proxy.mjs`), or attach from the terminal (`bin/my-ax.mjs`).

---

## Architecture & Hard Limits

| Layer | Responsibility |
|---|---|
| **Cloudflare Agents SDK** | Durable identity, WebSockets, alarms/schedules, MCP connections, RPC, child runs |
| **`pi-durable` harness** | Authoritative turn execution, message history, recovery, and compaction per `PiChatAgent` DO |
| **My AX** | Single-operator Access auth, Svelte 5 UI, `/brand`, realtime + layered voice, tile panels, PWAs, hooks, jobs, Attention, Desk, receipts |

| Surface | Hard Boundary |
|---|---|
| **Delegation** | Max 1,000 children/call, adaptive window 32, depth 1, 8 steps & 120s/child, 10-minute batch cap; unstarted children return `deferred`. |
| **Recurring jobs** | Max 10 active jobs/owner; cadence 60s–30d; names 200 chars, prompts 4,000 chars. |
| **Work Code Mode** | 32 KB source cap, 60s wall-clock cap, no ambient network. |
| **Workspace** | One shared `/home/user` per owner across chats, snapshotted to R2 (not continuous backup; concurrent edits do not merge). |
| **Machine** | Runs as the companion's OS user with no added privilege separation. |
| **Browser** | Public HTTP(S) only; no local cookies. |
| **Voice & Push** | Require browser permission and upstream provider availability; failed push keeps its Attention item. |

---

## Repository Map

```text
src/pi-engine/             PiChatAgent DO, gateway + Workers AI catalogs, tools, compaction guard
src/voice-tts.ts           Voice catalog (GPT Live 1.2 / Realtime 2.1, Gemini 4 Live, Aura-2, MeloTTS)
src/voice-realtime-*.ts    Server-side WebRTC SDP proxy + ask_agent session bridge
src/agent-settings.ts      Per-chat model, reasoning, layers, instructions, and metrics
src/killable-shell.ts      Cancellable Sandbox PGID execution and cleanup
src/tile-panel.ts          Programmable sidebar Svelte 5 tile panels
src/artifact-pwa.ts        Owner-gated installable artifact PWAs (/apps/:id)
src/conversation-hooks.ts  Scoped 1-way HTTP hook API (/api/hook/:hookId/*)
src/user-agent.ts          Owner root DO: job alarms, live desk presence, fan-out
src/agent-tree.ts          spawn_child / wait_child and parallel delegation
src/connector-agent.ts     Owner MCP connections and encrypted OAuth grants
src/routes/                Authenticated Hono HTTP routes (incl. /brand, /api/voice/*, /api/machines)
src/ui/                    Svelte 5 UI, WebRTC voice client, self-hosted bundles, allowlisted widgets
scripts/my-ax-oauth.mjs    Managed OAuth RFC 8628 device flow + lock-safe silent refresh
scripts/my-ax-mcp-proxy.mjs Stdio → Streamable HTTP MCP proxy with auto-refresh
bin/my-ax.mjs              Terminal chat attach & telemetry CLI
migrations/                D1 application and projection schemas
```

---

## If You Still Want To Run Or Fork It

You're on your own, but the machinery is all here:

```bash
npm ci
npm run check
npm run dev
```

For your own Cloudflare account (Workers, Containers, D1, KV, R2, Workers AI, Browser Rendering, Dynamic Worker Loader, and Cloudflare Access):

```bash
npx wrangler login
bash scripts/setup.sh
```

Then put your hostname behind a **Cloudflare Access** self-hosted application, turn on **Managed OAuth + Allow device authorization** (`15m` access token / `2w` grant session), set `CF_ACCESS_ISS`, `CF_ACCESS_AUD`, `BRIDGE_BASE_URL`, and `CLOUDFLARE_ACCOUNT_ID`, and redeploy. Each installation must own isolated Worker, D1, KV, R2, Durable Object, Access, and secret state.

### Docs & References

- [Feature Tour](./docs/feature-tour.md) · [Feature Status and Limits](./docs/feature-matrix.md)
- [Architecture](./docs/architecture.md) · [Principles](./docs/principles.md) · [Patterns](./docs/patterns.md)
- [Deploying My AX](./docs/deploy.md) · [Machine-Free Deploy](./docs/deploy-machine-free.md) · [Local Development](./docs/local-development.md) · [Deployment Proof](./proof/README.md)
- [Security Policy](./SECURITY.md) · [Contributing](./CONTRIBUTING.md) · [Changelog](./CHANGELOG.md)

<details>
<summary>Owner page proof markers (checked by automated smoke tests)</summary>

Each authenticated owner page keeps its raw API receipt link: `/attention` exposes `data-attention-api-receipt-href` plus a same-origin `data-attention-seen-form` to mark the current filtered view seen, `/runs` exposes `data-runs-api-receipt-href`, and `/jobs` exposes `data-jobs-api-receipt-href`.

</details>
