import type { ReflexReading } from "./cosm-reflex.js";

export declare const MAX_WIRE_BYTES: number;
export declare const MAX_PATCH_BYTES: number;

export interface CosmAuraSnapshot {
  rev: number;
  wire: string;
  ast: { root: Record<string, unknown> };
  values: Record<string, string | number | boolean>;
  lastPatch?: string;
}

export interface CosmAuraBridgeState {
  cosm: CosmAuraSnapshot | null;
}

export interface CosmAuraBridgeResult {
  ok: boolean;
  rev?: number;
  reason?: string;
  state: CosmAuraBridgeState;
}

export interface CosmAuraBridgeStats {
  lastRev: number;
  rejected: number;
}

export interface CosmAuraConnection {
  close(): void;
  getState(): CosmAuraBridgeState;
  getStats(): CosmAuraBridgeStats;
}

export interface CosmAuraBridge {
  applySync(msg?: { rev?: number; wire?: string; state?: Record<string, unknown> }): CosmAuraBridgeResult;
  applyPatch(msg?: { rev?: number; patch?: string }): CosmAuraBridgeResult;
  connectTransfusionRoom(wsUrl?: string, stateUrl?: string): CosmAuraConnection;
  getState(): CosmAuraBridgeState;
  getStats(): CosmAuraBridgeStats;
}

export declare function createCosmAuraBridge(opts?: {
  onUpdate?: (state: CosmAuraBridgeState) => void;
  /** Check every card with cosm-reflex before it is applied. */
  reflex?: boolean;
  onReflex?: (reading: ReflexReading) => void;
  WebSocket?: typeof WebSocket;
  fetch?: typeof fetch;
}): CosmAuraBridge;
