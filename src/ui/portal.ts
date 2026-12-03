export const PIP_HOST_CHANGE_EVENT = "my-ax:pip-host-change";
const BETA_ROOT_ID = "svelte-hono-beta-root";

const mountedPortals = new Set<HTMLElement>();
let activeHostDocument: Document | null = null;

export function activeAppDocument(): Document {
  return activeHostDocument ?? document;
}

export function activeAppWindow(): Window {
  return activeAppDocument().defaultView ?? window;
}

function portalContainer(target: Document): HTMLElement {
  return target.getElementById(BETA_ROOT_ID) ?? target.body;
}

export function movePortalsToDocument(target: Document): void {
  activeHostDocument = target === document ? null : target;
  const container = portalContainer(target);
  for (const node of mountedPortals) {
    if (node.ownerDocument !== target || node.parentElement !== container) {
      container.appendChild(node);
    }
  }
  window.dispatchEvent(new CustomEvent(PIP_HOST_CHANGE_EVENT, { detail: { document: target, window: target.defaultView ?? window } }));
}

export function portal(node: HTMLElement): { destroy: () => void } {
  mountedPortals.add(node);
  portalContainer(activeAppDocument()).appendChild(node);
  return {
    destroy: () => {
      mountedPortals.delete(node);
      node.remove();
    },
  };
}
