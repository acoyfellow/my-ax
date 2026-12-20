import type { CanvasCard } from "../canvas-board";

export type MissionStatusTone = "live" | "warn" | "paused" | "bad" | "done" | "muted";
export type MissionStatusIconKind = "bolt" | "pause" | "check" | "alert" | "stop";

export interface MissionStatusPresentation {
  status: string;
  tone: MissionStatusTone;
  pillLabel: string;
  ariaLabel: string;
  pulse: boolean;
  dot: boolean;
  iconKind: MissionStatusIconKind;
}

const MISSION_BOARD_URL_RE = /\/missions\/(msn_[^/?#]+)\/board(?:[/?#]|$)/;

export function extractMissionIdFromCard(card: Pick<CanvasCard, "kind" | "url"> | null | undefined): string | null {
  if (!card || card.kind !== "app" || typeof card.url !== "string") return null;
  const match = MISSION_BOARD_URL_RE.exec(card.url);
  return match ? match[1] : null;
}

export function missionBoardCardIds(cards: readonly Pick<CanvasCard, "kind" | "url">[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const card of cards) {
    const id = extractMissionIdFromCard(card);
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function hasMissionBoardCards(cards: readonly Pick<CanvasCard, "kind" | "url">[]): boolean {
  return missionBoardCardIds(cards).length > 0;
}

export function missionStatusPresentation(rawStatus: string | null | undefined): MissionStatusPresentation {
  const normalized = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
  switch (normalized) {
    case "active":
    case "running":
      return {
        status: normalized,
        tone: "live",
        pillLabel: normalized === "active" ? "active" : "running",
        ariaLabel: "Mission running",
        pulse: true,
        dot: true,
        iconKind: "bolt",
      };
    case "verifying":
      return {
        status: normalized,
        tone: "live",
        pillLabel: "verifying",
        ariaLabel: "Mission verifying",
        pulse: true,
        dot: true,
        iconKind: "bolt",
      };
    case "waiting_decision":
      return {
        status: normalized,
        tone: "warn",
        pillLabel: "needs decision",
        ariaLabel: "Mission waiting for decision",
        pulse: false,
        dot: true,
        iconKind: "alert",
      };
    case "paused":
      return {
        status: normalized,
        tone: "paused",
        pillLabel: "paused",
        ariaLabel: "Mission paused",
        pulse: false,
        dot: false,
        iconKind: "pause",
      };
    case "halted":
    case "failed":
      return {
        status: normalized,
        tone: "bad",
        pillLabel: normalized,
        ariaLabel: normalized === "failed" ? "Mission failed" : "Mission halted",
        pulse: false,
        dot: false,
        iconKind: "stop",
      };
    case "completed":
    case "done":
      return {
        status: normalized,
        tone: "done",
        pillLabel: "done",
        ariaLabel: "Mission completed",
        pulse: false,
        dot: false,
        iconKind: "check",
      };
    case "draft":
      return {
        status: normalized,
        tone: "muted",
        pillLabel: "draft",
        ariaLabel: "Mission draft",
        pulse: false,
        dot: false,
        iconKind: "bolt",
      };
    case "locked":
    case "armed":
      return {
        status: normalized,
        tone: "muted",
        pillLabel: normalized,
        ariaLabel: normalized === "locked" ? "Mission locked" : "Mission armed",
        pulse: false,
        dot: false,
        iconKind: "bolt",
      };
    default:
      return {
        status: normalized || "unknown",
        tone: "muted",
        pillLabel: "mission",
        ariaLabel: "Mission board",
        pulse: false,
        dot: false,
        iconKind: "bolt",
      };
  }
}
