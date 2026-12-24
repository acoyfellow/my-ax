export declare function validateBrowserUrl(raw: unknown, opts?: { allowHttp?: boolean }): { ok: true; url: string } | { ok: false; error: string };
export declare function clampViewport(viewport: unknown): { width: number; height: number };
export declare function validateBrowserAction(input: unknown): { ok: true; value: { action: string; url?: string; selector?: string; text?: string; expression?: string; viewport: { width: number; height: number } } } | { ok: false; error: string };
export declare function runCdpBrowserAction(input: {
  env: { BROWSER?: unknown };
  action: string;
  url?: string;
  selector?: string;
  text?: string;
  expression?: string;
  viewport?: { width?: number; height?: number };
  lattice?: { join(label: number, reason: string): void };
  allowHttp?: boolean;
  preferKitesurf?: boolean;
}): Promise<Record<string, unknown>>;
export declare function buildPlan9BrowserFiles(snapshot: unknown): Record<string, string>;
