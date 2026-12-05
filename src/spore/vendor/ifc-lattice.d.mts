export const IFC_LABELS: Readonly<{
  CLEAN: number;
  UNTRUSTED_WEB: number;
  UNTRUSTED_MAIL: number;
  SECRET_ENV: number;
  PRIVILEGED_MCP: number;
}>;
export const IFC_SINKS: ReadonlyArray<"net_egress" | "mcp_write" | "email_out" | "workspace_write">;
export function ifcLabelNames(mask: number): string[];
export function ifcMaskHex(mask: number): string;
export function ifcSinkMatrix(mask: number): Record<string, { allowed: boolean; blockedBy: string[] }>;
export class IfcLattice {
  actor: string;
  mask: number;
  clock: number;
  joins: Array<Record<string, unknown>>;
  audit: Array<Record<string, unknown>>;
  constructor(options?: { label?: number; actor?: string; clock?: number });
  join(bit: number, source?: string): number;
  canFlow(sink: string): { allowed: boolean; blockedBy: string[] };
  snapshot(): Record<string, unknown>;
}
