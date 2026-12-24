export interface BrowserRunDevToolsTarget {
  id: string;
  type: string;
  url: string;
  title?: string;
}

export interface BrowserRunRuntime {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  quickAction?(
    action: "screenshot" | "content" | "markdown" | "accessibilityTree" | "snapshot",
    options: Record<string, unknown>,
  ): Promise<Response>;
  acquire?(options?: { keepAlive?: number }): Promise<{ sessionId: string }>;
  connectSession?(sessionId: string): Promise<{ sessionId: string; webSocket: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> } }>;
  getLiveView?(sessionId: string, options?: { mode?: "tab" | "full" | "devtools" }): Promise<{ devtoolsFrontendUrl: string; options?: { mode?: "tab" | "full" | "devtools" } }>;
  closeSession?(sessionId: string): Promise<{ status: "closing" | "closed" }>;
  limits?(): Promise<unknown>;
  devtools?: {
    listTargets(sessionId: string): Promise<BrowserRunDevToolsTarget[]>;
    newTarget(sessionId: string, url?: string): Promise<BrowserRunDevToolsTarget>;
  };
}

export function asBrowserRunRuntime(binding: unknown): BrowserRunRuntime | null {
  if (!binding || typeof binding !== "object") return null;
  return binding as BrowserRunRuntime;
}
