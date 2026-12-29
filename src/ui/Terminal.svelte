<script lang="ts">
  import { onMount } from "svelte";
  import { usableTerminalGrid } from "../terminal-protocol";
  import { TerminalSocket, terminalMachines, terminalTarget, terminalUrl, type TerminalMachine, type TerminalStatus } from "./terminal-socket";

  let { onClose }: { onClose?: () => void } = $props();
  const sessionListId = $props.id();

  let status = $state<TerminalStatus>("closed");
  let detail = $state<string | null>(null);
  let hostEl: HTMLDivElement | null = null;
  let socket: TerminalSocket | null = null;
  let term: { write: (data: string | Uint8Array) => void; cols?: number; rows?: number; destroy?: () => void } | null = null;
  let connectedUrl = "";
  let painted = $state(false);
  let machines = $state<TerminalMachine[]>([]);
  let machine = $state("");
  let session = $state("main");
  let usedSandbox = false;

  const statusLabel = $derived(
    !painted && status === "ready"
      ? "waiting"
      : status === "ready"
        ? "live"
        : status === "connecting"
          ? "connecting"
          : status === "error"
            ? "error"
            : "closed",
  );

  function attachWhenWide(cols: number, rows: number) {
    if (!usableTerminalGrid(cols, rows)) {
      detail = "waiting for a wide enough host before opening the pty";
      return;
    }
    const target = terminalTarget(machine, session);
    if (!target) {
      detail = "a session name may only use letters, digits, - and _";
      return;
    }
    const url = terminalUrl(window.location.origin, cols, rows, target);
    // A machine terminal keeps its connection when the size changes.
    const connection = target.kind === "machine" ? terminalUrl(window.location.origin, 0, 0, target) : url;
    if (!socket) {
      socket = new TerminalSocket({
        onBytes: (bytes) => {
          painted = true;
          term?.write(bytes);
        },
        onStatus: (next, why) => {
          status = next;
          detail = why ?? null;
          if (next === "ready" && machine) socket?.resize(Number(term?.cols ?? 0), Number(term?.rows ?? 0));
        },
      });
    }
    if (connectedUrl === connection && (status === "ready" || status === "connecting")) {
      socket.resize(cols, rows);
      return;
    }
    socket.close();
    connectedUrl = connection;
    if (target.kind === "sandbox") usedSandbox = true;
    socket.connect(url);
  }

  async function start() {
    if (!hostEl || term) return;
    const { mount } = await import("cloudterm");
    term = await mount(hostEl, {
      onData: (bytes: Uint8Array) => {
        if (!socket?.send(bytes)) detail = "the terminal is not connected";
      },
      onResize: (cols: number, rows: number) => {
        attachWhenWide(cols, rows);
      },
    });
    attachWhenWide(Number(term.cols ?? 0), Number(term.rows ?? 0));
  }

  function reconnect() {
    painted = false;
    connectedUrl = "";
    attachWhenWide(Number(term?.cols ?? 0), Number(term?.rows ?? 0));
  }

  async function loadMachines() {
    const response = await fetch("/api/machines", { credentials: "include" }).catch(() => null);
    if (response?.ok) machines = terminalMachines(await response.json().catch(() => null));
  }

  function switchTarget() {
    socket?.close();
    term?.write("\x1bc");
    reconnect();
  }

  async function persistWorkspace() {
    if (!usedSandbox) return;
    const response = await fetch("/api/workspace/snapshot", { method: "POST", credentials: "include", keepalive: true });
    if (!response.ok) detail = "workspace changes could not be saved";
  }

  async function hide() {
    socket?.close();
    await persistWorkspace();
    onClose?.();
  }

  onMount(() => {
    void start();
    void loadMachines();
    return () => {
      socket?.close();
      void persistWorkspace();
      term?.destroy?.();
    };
  });
</script>

<section class="inline-terminal" data-inline-terminal="1" data-on-demand="1" aria-label="Workspace terminal">
  <header class="term-head">
    <strong>Terminal</strong>
    <span class="term-pill" data-status={painted ? status : status === "ready" ? "connecting" : status}>{statusLabel}</span>
    <select class="term-btn" aria-label="Where the terminal runs" bind:value={machine} onchange={switchTarget} onfocus={() => void loadMachines()}>
      <option value="">Sandbox</option>
      {#if machine && !machines.some((item) => item.name === machine)}
        <option value={machine}>{machine} (offline)</option>
      {/if}
      {#each machines as item (item.name)}
        <option value={item.name}>{item.title}</option>
      {/each}
    </select>
    {#if machine}
      <input class="term-btn term-session" aria-label="Session name" list={sessionListId} maxlength="64" spellcheck="false" autocapitalize="off" autocomplete="off" bind:value={session} onchange={switchTarget} />
      <datalist id={sessionListId}>
        <option value="main"></option>
        <option value="pi"></option>
      </datalist>
    {/if}
    <div class="term-spacer"></div>
    {#if status !== "ready" || !painted}
      <button type="button" class="term-btn" onclick={reconnect}>Reconnect</button>
    {/if}
    <button type="button" class="term-btn" onclick={hide} aria-label="Hide terminal">Hide</button>
  </header>
  {#if detail}
    <p class="term-detail">{detail}</p>
  {/if}
  <div bind:this={hostEl} class="term-host"></div>
</section>

<style>
  .inline-terminal {
    margin: 0.5rem 0;
    border: 1px solid var(--color-line, rgb(255 255 255 / 0.11));
    border-radius: 12px;
    background: #0e0e0d;
    color: #f7f5f2;
    min-width: 40ch;
    max-width: 100%;
    overflow: hidden;
  }
  .term-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.65rem;
    border-bottom: 1px solid rgb(255 255 255 / 0.11);
  }
  .term-spacer { flex: 1; }
  .term-pill {
    font-size: 0.72rem;
    padding: 0.1rem 0.45rem;
    border-radius: 999px;
    border: 1px solid #4a2b18;
  }
  .term-pill[data-status="ready"] { color: #3fb950; border-color: #3fb950; }
  .term-pill[data-status="connecting"] { color: #d29922; border-color: #d29922; }
  .term-pill[data-status="error"] { color: #f85149; border-color: #f85149; }
  .term-btn {
    font: inherit;
    font-size: 0.8rem;
    padding: 0.2rem 0.5rem;
    border-radius: 0.35rem;
    border: 1px solid #4a2b18;
    background: #1d1c1a;
    color: inherit;
    cursor: pointer;
  }
  .term-session { width: 9ch; cursor: text; }
  .term-btn:hover { border-color: var(--s-brand, #f6821f); }
  .term-detail {
    margin: 0;
    padding: 0.3rem 0.65rem;
    font-size: 0.78rem;
    color: #f85149;
  }
  .term-host {
    height: 12rem;
    min-width: 40ch;
    overflow: hidden;
    padding: 0.35rem;
  }
</style>
