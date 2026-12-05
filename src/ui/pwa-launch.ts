export type ShareLaunchPayload = {
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
};

export type LaunchFileHandle = {
  getFile(): Promise<File>;
};

export type LaunchParamsLike = {
  readonly files?: ReadonlyArray<LaunchFileHandle>;
  readonly targetURL?: string;
};

export type LaunchQueueLike = {
  setConsumer(consumer: (params: LaunchParamsLike) => void | Promise<void>): void;
};

export type NavigatorWithWebInstall = {
  install?: (installUrl?: string, manifestId?: string) => Promise<unknown>;
  getInstalledRelatedApps?: () => Promise<ReadonlyArray<{ id?: string; url?: string; platform?: string }>>;
};

export function parseShareTargetQuery(search: string): ShareLaunchPayload | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (params.get("action") !== "share" && params.get("share") !== "1") return null;
  const title = params.get("title")?.trim() || undefined;
  const text = params.get("text")?.trim() || undefined;
  const url = params.get("url")?.trim() || undefined;
  if (!title && !text && !url) return null;
  return { title, text, url };
}

export function formatShareDraft(payload: ShareLaunchPayload): string {
  const parts: string[] = [];
  if (payload.title) parts.push(payload.title);
  if (payload.text && payload.text !== payload.title) parts.push(payload.text);
  if (payload.url && !parts.some((p) => p.includes(payload.url!))) parts.push(payload.url);
  return parts.join("\n\n");
}

export function stripShareQueryFromUrl(href: string): string {
  try {
    const u = new URL(href);
    for (const key of ["action", "share", "title", "text", "url"]) {
      u.searchParams.delete(key);
    }
    const qs = u.searchParams.toString();
    return `${u.pathname}${qs ? `?${qs}` : ""}${u.hash}`;
  } catch {
    return href;
  }
}

export function installLaunchQueueConsumer(
  targetWindow: { launchQueue?: LaunchQueueLike } | undefined,
  onFiles: (files: File[]) => void,
): boolean {
  const queue = targetWindow?.launchQueue;
  if (!queue || typeof queue.setConsumer !== "function") return false;
  queue.setConsumer(async (params) => {
    const handles = Array.isArray(params?.files) ? params.files : [];
    if (!handles.length) return;
    const loaded: File[] = [];
    for (const handle of handles) {
      try {
        if (typeof handle?.getFile === "function") {
          loaded.push(await handle.getFile());
        }
      } catch {}
    }
    if (loaded.length > 0) onFiles(loaded);
  });
  return true;
}

export function supportsWebInstall(nav: NavigatorWithWebInstall | undefined): boolean {
  return typeof nav?.install === "function";
}

export async function installWidgetPwa(
  artifactId: string,
  origin: string,
  nav: NavigatorWithWebInstall | undefined = typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithWebInstall) : undefined,
  openFallback: (url: string) => void = (url) => {
    if (typeof window !== "undefined") window.open(url, "_blank", "noopener");
  },
): Promise<"installed" | "fallback"> {
  const appPath = `/apps/${encodeURIComponent(artifactId)}`;
  const appUrl = `${origin.replace(/\/+$/, "")}${appPath}`;
  if (supportsWebInstall(nav)) {
    try {
      await nav!.install!(appUrl, appPath);
      return "installed";
    } catch {}
  }
  openFallback(appPath);
  return "fallback";
}
