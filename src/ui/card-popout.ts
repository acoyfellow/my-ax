import { LIVE_PAGE_SANDBOX } from "../live-page";
import { installLivePageHost } from "./live-page-host";
import { installWidgetMediaHost } from "./widget-media-host";
import type { CanvasCard } from "../canvas-board";
import { BLOODTERM_PATH, isBloodtermCard } from "../bloodterm-card";
import { firefoxScreenSrc } from "../browser-engine";

export type ScreenOption = {
  readonly id: string;
  readonly label: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly isPrimary: boolean;
};

type DetailedScreenLike = {
  label?: string;
  availLeft?: number;
  availTop?: number;
  availWidth?: number;
  availHeight?: number;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  isPrimary?: boolean;
};

type WindowWithScreenDetails = {
  getScreenDetails?: () => Promise<{ screens?: ReadonlyArray<DetailedScreenLike> }>;
  documentPictureInPicture?: {
    requestWindow(options: { width: number; height: number }): Promise<Window>;
  };
  open?: (url?: string, target?: string, features?: string) => Window | null;
};

export function cardPopOutTarget(card: CanvasCard): { src: string; sandbox: string | null } | null {
  if (card.kind === "computer" && card.computerId) {
    return { src: `/api/computers/${encodeURIComponent(card.computerId)}/screen/`, sandbox: null };
  }
  if (card.kind === "browser") {
    if (card.computerId) {
      return { src: firefoxScreenSrc(card.computerId, card.url), sandbox: null };
    }
    if (card.recordingId) {
      return { src: `/browser/replay/${encodeURIComponent(card.recordingId)}?embed=1`, sandbox: null };
    }
  }
  if (isBloodtermCard(card)) return { src: BLOODTERM_PATH, sandbox: null };
  if (card.kind === "app" && card.url) {
    return { src: card.url, sandbox: LIVE_PAGE_SANDBOX };
  }
  if (card.kind === "widget" && card.artifactId) {
    return { src: `/api/artifacts/${encodeURIComponent(card.artifactId)}/preview?inline=1`, sandbox: "allow-scripts" };
  }
  return null;
}

export function buildPopupFeaturesForScreen(
  screen: Pick<ScreenOption, "left" | "top" | "width" | "height">,
  desiredWidth = 760,
  desiredHeight = 560,
): string {
  const width = Math.min(desiredWidth, Math.max(360, Math.round(screen.width * 0.85)));
  const height = Math.min(desiredHeight, Math.max(300, Math.round(screen.height * 0.85)));
  const left = Math.round(screen.left + Math.max(0, (screen.width - width) / 2));
  const top = Math.round(screen.top + Math.max(0, (screen.height - height) / 2));
  return `popup=yes,width=${width},height=${height},left=${left},top=${top}`;
}

export function supportsMultiScreenPlacement(
  win: WindowWithScreenDetails | undefined = typeof window !== "undefined" ? (window as unknown as WindowWithScreenDetails) : undefined,
): boolean {
  return typeof win?.getScreenDetails === "function";
}

export async function listExternalScreens(
  win: WindowWithScreenDetails | undefined = typeof window !== "undefined" ? (window as unknown as WindowWithScreenDetails) : undefined,
): Promise<ScreenOption[]> {
  if (typeof win?.getScreenDetails !== "function") return [];
  try {
    const details = await win.getScreenDetails();
    const screens = Array.isArray(details?.screens) ? details.screens : [];
    return screens.map((s, idx) => ({
      id: `screen-${idx}`,
      label: s.label?.trim() || (s.isPrimary ? "Primary display" : `Display ${idx + 1}`),
      left: Number(s.availLeft ?? s.left ?? 0),
      top: Number(s.availTop ?? s.top ?? 0),
      width: Number(s.availWidth ?? s.width ?? 1280),
      height: Number(s.availHeight ?? s.height ?? 800),
      isPrimary: Boolean(s.isPrimary),
    }));
  } catch {
    return [];
  }
}

export async function popOutCanvasCard(
  card: CanvasCard,
  options: { screen?: ScreenOption } = {},
  win: WindowWithScreenDetails | undefined = typeof window !== "undefined" ? (window as unknown as WindowWithScreenDetails) : undefined,
): Promise<"pip" | "popup" | "unsupported"> {
  const target = cardPopOutTarget(card);
  if (!target || !win) return "unsupported";

  if (!options.screen && typeof win.documentPictureInPicture?.requestWindow === "function") {
    try {
      const pip = await win.documentPictureInPicture.requestWindow({ width: 640, height: 480 });
      const doc = pip.document;
      doc.title = card.title;
      doc.documentElement.style.cssText = "height:100%;margin:0;background:#151514;";
      doc.body.style.cssText = "height:100%;margin:0;overflow:hidden;display:flex;flex-direction:column;background:#151514;";
      const iframe = doc.createElement("iframe");
      iframe.src = target.src;
      iframe.title = card.title;
      iframe.style.cssText = "flex:1;width:100%;height:100%;border:0;display:block;";
      if (target.sandbox) iframe.setAttribute("sandbox", target.sandbox);
      iframe.setAttribute("referrerpolicy", "no-referrer");
      if (card.kind === "widget") installWidgetMediaHost(pip);
      if (card.kind === "app") {
        installLivePageHost(pip);
        iframe.allowFullscreen = true;
      }
      doc.body.appendChild(iframe);
      return "pip";
    } catch {}
  }

  if (typeof win.open === "function") {
    const features = options.screen
      ? buildPopupFeaturesForScreen(options.screen)
      : "popup=yes,width=760,height=560";
    const popup = win.open(target.src, `myax-card-${card.id}`, features);
    if (popup) return "popup";
  }

  return "unsupported";
}
