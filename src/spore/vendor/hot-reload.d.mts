export function resolveDeployVersion(env: unknown): string;
export function stampVersionHeader(response: Response, version: string): Response;
export function createRailEventStream(options?: {
  boxName?: string;
  releaseId?: string;
  version?: string;
  signal?: AbortSignal;
}): Response;
