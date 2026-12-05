export const PREVIEW_COMPATIBILITY_DATE: string;
export function detectPreviewEntrypoint(
  fileMap: Map<string, Uint8Array | string> | Record<string, Uint8Array | string>,
): { mode: "worker-js" | "static-html" | "directory"; entryPath: string | null };
export function buildBoxPreviewManifest(options: {
  boxName: string;
  fileMap: Map<string, Uint8Array | string> | Record<string, Uint8Array | string>;
  origin?: string;
}): Record<string, unknown>;
export function serveBoxLivePreview(options: {
  env: unknown;
  boxName: string;
  fileMap: Map<string, Uint8Array | string> | Record<string, Uint8Array | string>;
  request: Request;
  subpath?: string;
  origin?: string;
}): Promise<Response>;
