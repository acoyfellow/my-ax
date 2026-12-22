import type { ToolResultWidget } from "./tool-result-widgets";

export type TurnToolPart = {
  type?: string;
  tool?: {
    id: string;
    name: string;
    state?: string;
    result?: unknown;
  };
};

export type TurnArtifactItem = {
  key: string;
  toolId: string;
  toolName: string;
  result: unknown;
  widget: ToolResultWidget;
  kindLabel: string;
  title: string;
  updates: number;
};

export type TurnArtifactsSummary = {
  show: boolean;
  count: number;
  summary: string;
  items: TurnArtifactItem[];
};

const INCLUDED_KINDS = new Set<ToolResultWidget["kind"]>([
  "svelte-artifact",
  "inline-video",
  "inline-raster-image",
  "generated-images",
  "audio-message",
  "mcp-app",
  "personal-app",
  "mission-card",
  "browser-run",
  "named-computer",
]);

function kindLabelFor(kind: ToolResultWidget["kind"]): string {
  switch (kind) {
    case "svelte-artifact": return "widget";
    case "inline-video": return "video";
    case "inline-raster-image": return "image";
    case "generated-images": return "image";
    case "audio-message": return "audio";
    case "mcp-app": return "app";
    case "personal-app": return "app";
    case "mission-card": return "mission";
    case "browser-run": return "browser";
    case "named-computer": return "computer";
    default: return "artifact";
  }
}

function stableKeyFor(widget: ToolResultWidget, fallbackId: string): string {
  switch (widget.kind) {
    case "svelte-artifact": return `svelte:${widget.artifactId}`;
    case "inline-video": return `video:${widget.src}`;
    case "inline-raster-image": return `image:${widget.src}`;
    case "generated-images": return `images:${widget.images[0]?.src ?? fallbackId}`;
    case "audio-message": return `audio:${widget.audioId}`;
    case "personal-app": return `papp:${widget.slug}`;
    case "named-computer": return `pc:${widget.computerId}`;
    case "mission-card": return `mission:${widget.id}`;
    case "mcp-app": return `mcp:${widget.title}:${widget.resourceUri}`;
    case "browser-run": return `browser:${widget.url ?? fallbackId}`;
    default: return `other:${fallbackId}`;
  }
}

function titleFor(widget: ToolResultWidget): string {
  switch (widget.kind) {
    case "svelte-artifact": return widget.title;
    case "inline-video": return widget.title ?? widget.label;
    case "inline-raster-image": return widget.caption ?? widget.alt;
    case "generated-images": return widget.prompt || widget.images[0]?.model || "Generated image";
    case "audio-message": return widget.title;
    case "personal-app": return widget.title;
    case "named-computer": return widget.title;
    case "mission-card": return widget.title;
    case "mcp-app": return widget.title;
    case "browser-run": return widget.url ?? "Browser run";
    default: return "Artifact";
  }
}

function formatSummary(items: readonly TurnArtifactItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.kindLabel, (counts.get(item.kindLabel) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [label, n] of counts) {
    parts.push(n === 1 ? label : `${n} ${label}s`);
  }
  return parts.join(", ");
}

export function collectTurnArtifacts(
  parts: readonly TurnToolPart[] | undefined,
  resolveWidget: (toolId: string, result: unknown, toolName: string) => ToolResultWidget,
): TurnArtifactsSummary {
  if (!parts?.length) return { show: false, count: 0, summary: "", items: [] };
  let toolCount = 0;
  const byKey = new Map<string, TurnArtifactItem>();
  for (const part of parts) {
    if (part.type !== "tool" || !part.tool) continue;
    toolCount += 1;
    const { id, name, result } = part.tool;
    if (result === undefined || result === null) continue;
    const widget = resolveWidget(id, result, name);
    if (!INCLUDED_KINDS.has(widget.kind)) continue;
    const key = stableKeyFor(widget, id);
    const existing = byKey.get(key);
    if (existing) {
      existing.toolId = id;
      existing.toolName = name;
      existing.result = result;
      existing.widget = widget;
      existing.title = titleFor(widget);
      existing.updates += 1;
    } else {
      byKey.set(key, {
        key,
        toolId: id,
        toolName: name,
        result,
        widget,
        kindLabel: kindLabelFor(widget.kind),
        title: titleFor(widget),
        updates: 1,
      });
    }
  }
  const items = Array.from(byKey.values());
  const hasMultipleUpdates = items.some((item) => item.updates > 1);
  const show = items.length > 0 && (toolCount >= 2 || hasMultipleUpdates);
  return {
    show,
    count: items.length,
    summary: formatSummary(items),
    items,
  };
}
