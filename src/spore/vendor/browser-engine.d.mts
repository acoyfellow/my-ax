export function validateBrowserUrl(raw: string, options?: { allowHttp?: boolean }): { ok: true; url: string } | { ok: false; error: string };
export function validateBrowserAction(input: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; error: string };
export function runCdpBrowserAction(options: {
  browserBinding: unknown;
  action: Record<string, unknown>;
  lastUrl?: string;
  allowHttp?: boolean;
}): Promise<Record<string, unknown>>;
export function buildPlan9BrowserFiles(snapshot: Record<string, unknown> | null): Record<string, string>;
