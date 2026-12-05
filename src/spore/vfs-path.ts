export const PLAN9_MOUNTS = [
  "/mnt/workspace",
  "/mnt/canvas/board.json",
  "/mnt/scout/findings.json",
  "/mnt/receipts/chain.json",
  "/mnt/ifc/state.json",
  "/mnt/checkpoints/list.json",
] as const;

export function classifyVfsPath(rawPath: string):
  | { mount: "root" }
  | { mount: "workspace"; relPath: string }
  | { mount: "canvas" }
  | { mount: "scout" }
  | { mount: "receipts" }
  | { mount: "ifc" }
  | { mount: "checkpoints" } {
  const norm = String(rawPath ?? "").trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!norm || norm === "/" || norm === "/mnt" || norm === "/mnt/") return { mount: "root" };
  if (norm === "/mnt/canvas/board.json" || norm === "/mnt/canvas") return { mount: "canvas" };
  if (norm === "/mnt/scout/findings.json" || norm === "/mnt/scout") return { mount: "scout" };
  if (norm === "/mnt/receipts/chain.json" || norm === "/mnt/receipts") return { mount: "receipts" };
  if (norm === "/mnt/ifc/state.json" || norm === "/mnt/ifc") return { mount: "ifc" };
  if (norm === "/mnt/checkpoints/list.json" || norm === "/mnt/checkpoints") return { mount: "checkpoints" };
  if (norm === "/mnt/workspace" || norm === "/mnt/workspace/") return { mount: "workspace", relPath: "" };
  if (norm.startsWith("/mnt/workspace/")) return { mount: "workspace", relPath: norm.slice("/mnt/workspace/".length) };
  return { mount: "workspace", relPath: norm.replace(/^\/+/, "") };
}
