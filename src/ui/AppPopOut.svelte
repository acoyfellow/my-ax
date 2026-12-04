<script lang="ts">
  import { onMount } from "svelte";
  import NavIconButton from "./NavIconButton.svelte";
  import { movePortalsToDocument } from "./portal";
  import { APP_PIP_OPTIONS, copiedStyles, documentPip, mirroredAttributes } from "./root-pip";

  const APP_MOUNT_ID = "svelte-hono-beta-root";
  const SYNCED_ROOT_PROPERTIES = ["--sessions-dock-width", "--attention-dock-width", "--inspector-dock-width", "--artifacts-dock-width", "--appbar-height"] as const;

  let supported = $state(false);
  let popped = $state(false);
  let pipWindow: Window | null = null;

  function syncRootState(target: Document) {
    for (const [name, value] of mirroredAttributes(document.documentElement)) {
      if (name === "style") continue;
      target.documentElement.setAttribute(name, value);
    }
    const sessionsOpen = document.documentElement.getAttribute("data-svelte-sessions-open");
    if (sessionsOpen === null) target.documentElement.removeAttribute("data-svelte-sessions-open");
    else target.documentElement.setAttribute("data-svelte-sessions-open", sessionsOpen);
    for (const name of SYNCED_ROOT_PROPERTIES) {
      const value = document.documentElement.style.getPropertyValue(name);
      if (value) target.documentElement.style.setProperty(name, value);
      else target.documentElement.style.removeProperty(name);
    }
    target.documentElement.dataset.pip = "1";
  }

  function copyDocumentShell(target: Document) {
    syncRootState(target);
    for (const style of copiedStyles(document.styleSheets)) {
      if (style.kind === "link") {
        const link = target.createElement("link");
        link.rel = "stylesheet";
        link.href = style.href;
        target.head.append(link);
      } else {
        const element = target.createElement("style");
        element.textContent = style.css;
        target.head.append(element);
      }
    }
    target.title = document.title;
    target.body.className = document.body.className;
    target.body.style.cssText = "margin:0;height:100vh;display:flex;flex-direction:column;";
  }

  function observePipMirrors(opened: Window): () => void {
    const rootObserver = new MutationObserver(() => syncRootState(opened.document));
    rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "style", "data-svelte-sessions-open"],
    });
    const headObserver = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLStyleElement) {
            const copy = opened.document.createElement("style");
            copy.textContent = node.textContent;
            opened.document.head.append(copy);
          } else if (node instanceof HTMLLinkElement && node.rel === "stylesheet" && node.href) {
            const copy = opened.document.createElement("link");
            copy.rel = "stylesheet";
            copy.href = node.href;
            opened.document.head.append(copy);
          }
        }
      }
    });
    headObserver.observe(document.head, { childList: true });
    const forwardKeydown = (event: KeyboardEvent) => {
      const isShortcut = ((event.metaKey || event.ctrlKey) && !event.altKey) || event.key === "Escape";
      if (!isShortcut) return;
      const forwarded = new KeyboardEvent("keydown", {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        bubbles: true,
        cancelable: true,
      });
      if (!document.dispatchEvent(forwarded)) event.preventDefault();
    };
    opened.document.addEventListener("keydown", forwardKeydown);
    return () => {
      rootObserver.disconnect();
      headObserver.disconnect();
      opened.document.removeEventListener("keydown", forwardKeydown);
    };
  }

  async function popOut() {
    const api = documentPip(window);
    const app = document.getElementById(APP_MOUNT_ID);
    if (!api || !app) return;
    if (api.window) { api.window.focus(); return; }
    const opened = await api.requestWindow(APP_PIP_OPTIONS).catch(() => null);
    if (!opened) return;
    copyDocumentShell(opened.document);
    const placeholder = document.createElement("div");
    placeholder.dataset.appPoppedOut = "";
    placeholder.className = "app-popped-out";
    placeholder.innerHTML = `<p>my ax is in the pop-out window.</p><button type="button">Bring it back</button>`;
    placeholder.querySelector("button")?.addEventListener("click", () => opened.close());
    app.before(placeholder);
    opened.document.body.append(app);
    movePortalsToDocument(opened.document);
    const stopMirrors = observePipMirrors(opened);
    pipWindow = opened;
    popped = true;
    document.documentElement.dataset.pipActive = "1";
    opened.addEventListener("pagehide", () => {
      stopMirrors();
      placeholder.replaceWith(app);
      movePortalsToDocument(document);
      pipWindow = null;
      popped = false;
      delete document.documentElement.dataset.pipActive;
    }, { once: true });
  }

  function toggle() {
    if (pipWindow) pipWindow.close();
    else void popOut();
  }

  onMount(() => {
    supported = documentPip(window) !== null;
  });
</script>

{#if supported}
  <NavIconButton label={popped ? "Return my ax to the tab" : "Pop out my ax (stays on top)"} title={popped ? "Back to tab" : "Pop out"} onclick={toggle} aria-pressed={popped} data-app-popout="" data-popped={popped ? "1" : "0"}>
    {#if popped}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 9l-5 5M10 9.5V14h4.5" /></svg>
    {:else}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><rect x="12" y="11" width="7" height="7" rx="1" fill="currentColor" stroke="none" /></svg>
    {/if}
  </NavIconButton>
{/if}

<style>
  :global(.app-popped-out) { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; background: var(--bg); color: var(--fg-mut); font-size: 14px; }
  :global(.app-popped-out button) { min-height: 44px; padding: 0 16px; border: 1px solid var(--line); border-radius: 8px; color: var(--fg); background: var(--bg-alt); }
</style>
