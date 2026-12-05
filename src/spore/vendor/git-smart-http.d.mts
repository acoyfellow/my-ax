export function handleGitInfoRefs(options: {
  service: string;
  fileMap: Map<string, Uint8Array | string> | Record<string, Uint8Array | string>;
  boxName?: string;
  refName?: string;
}): Promise<Response>;
export function handleGitUploadPack(options: {
  fileMap: Map<string, Uint8Array | string> | Record<string, Uint8Array | string>;
  boxName?: string;
  requestBody?: ArrayBuffer | Uint8Array;
}): Promise<Response>;
export function handleGitReceivePack(options: {
  fileMap: Map<string, Uint8Array | string> | Record<string, Uint8Array | string>;
  requestBody: ArrayBuffer | Uint8Array;
  onApplyFiles?: (files: Record<string, Uint8Array>) => Promise<void> | void;
  boxName?: string;
}): Promise<{
  response: Response;
  applied?: boolean;
  fileCount?: number;
  files?: Record<string, Uint8Array>;
  commitOid?: string;
}>;
