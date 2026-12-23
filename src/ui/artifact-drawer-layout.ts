export const ARTIFACT_PANEL_DEFAULT_WIDTH = 420;
export const ARTIFACT_PANEL_MIN_WIDTH = 300;
export const ARTIFACT_PANEL_MAX_RATIO = 0.95;
export const ARTIFACT_CONVERSATION_MIN_WIDTH = 360;
export const ARTIFACT_DOCK_BREAKPOINT = 1040;
export const ARTIFACT_PANEL_LAYOUT_KEY = "my-ax-artifacts-panel";

export type ArtifactPanelLayout = {
  open: boolean;
  width: number;
  maximized: boolean;
};

export const DEFAULT_ARTIFACT_PANEL_LAYOUT: ArtifactPanelLayout = {
  open: false,
  width: ARTIFACT_PANEL_DEFAULT_WIDTH,
  maximized: false,
};

export function artifactBoardColumnsForWidth(panelWidthPx: number): number {
  if (!Number.isFinite(panelWidthPx) || panelWidthPx < 480) return 1;
  if (panelWidthPx < 640) return 2;
  if (panelWidthPx < 800) return 3;
  if (panelWidthPx < 960) return 4;
  if (panelWidthPx < 1160) return 6;
  return 8;
}

export function canDockArtifactPanel(viewportWidth: number): boolean {
  return viewportWidth >= ARTIFACT_DOCK_BREAKPOINT;
}

export function maxArtifactPanelWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return ARTIFACT_PANEL_DEFAULT_WIDTH;
  return Math.max(ARTIFACT_PANEL_MIN_WIDTH, Math.round(viewportWidth * ARTIFACT_PANEL_MAX_RATIO));
}

export function clampArtifactPanelWidth(requested: number, viewportWidth: number): number {
  const maxWidth = maxArtifactPanelWidth(viewportWidth);
  return Math.round(Math.min(Math.max(requested, ARTIFACT_PANEL_MIN_WIDTH), maxWidth));
}

export function artifactDockReservation(panelWidth: number, viewportWidth: number, leftDockWidth = 0): number {
  const available = Math.max(0, viewportWidth - ARTIFACT_CONVERSATION_MIN_WIDTH - Math.max(0, leftDockWidth));
  return Math.round(Math.min(Math.max(0, panelWidth), available));
}

export function parseArtifactPanelLayout(raw: string | null): ArtifactPanelLayout {
  if (!raw) return DEFAULT_ARTIFACT_PANEL_LAYOUT;
  try {
    const parsed = JSON.parse(raw) as Partial<ArtifactPanelLayout>;
    return {
      open: typeof parsed.open === "boolean" ? parsed.open : DEFAULT_ARTIFACT_PANEL_LAYOUT.open,
      width:
        typeof parsed.width === "number" && Number.isFinite(parsed.width)
          ? parsed.width
          : DEFAULT_ARTIFACT_PANEL_LAYOUT.width,
      maximized: typeof parsed.maximized === "boolean" ? parsed.maximized : false,
    };
  } catch {
    return DEFAULT_ARTIFACT_PANEL_LAYOUT;
  }
}
