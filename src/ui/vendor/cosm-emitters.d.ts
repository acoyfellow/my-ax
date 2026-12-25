/** Receipt cards as compact COSM, each at most MAX_WIRE bytes. */
export const MAX_WIRE: number;
export function wireBytes(wire: string): number;
export const EMITTERS: Record<string, (data?: unknown) => string>;
export function emitTool(tool: string, data?: unknown): string;
