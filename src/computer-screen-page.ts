// A named computer's screen page is served from this origin, and an agent can
// replace anything on that computer. So the page and its scripts only run here
// when they are byte for byte the release we ship; the rest is contained.
import { containedHeaders } from "./live-page";

/** Built from VOXL_VERSION with the esbuild version in Dockerfile.computer, and the title in VOXL_COMMAND. Update these together. */
export const SCREEN_RELEASE = {
  voxl: "0.3.2",
  esbuild: "0.28.2",
  title: "my-ax-computer",
  files: {
    "/": { type: "text/html; charset=utf-8", sha256: "2e7e84c0423cc38e99635cea9edeb7b9909c4f44e36ab250798433d14adf12c7" },
    "/client.js": { type: "text/javascript", sha256: "29c59c0d83b05c9f1f973f00a0a7c0308e489e51cbd0051374aa101b5de48c73" },
    "/worker.js": { type: "text/javascript", sha256: "5177221039e44439388e5cd856326289e2795a5955438b4432dd888b696e54f2" },
    "/audio.js": { type: "text/javascript", sha256: "f091cdd3b2b9e85563b5640921ae733593721e02fc169568e9194f9174161e5a" },
    "/mic.js": { type: "text/javascript", sha256: "2edcf8cbafe4723f9cd704181f18a6ad4997815a9d80b32e26eb33a75a78b4fa" },
  } as Record<string, { type: string; sha256: string }>,
};

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Everything a computer answers on its screen route goes out through here. */
export async function containScreen(path: string, response: Response): Promise<Response> {
  // Built fresh so the computer cannot set cookies on the socket's handshake.
  if (response.webSocket) return new Response(null, { status: 101, webSocket: response.webSocket });
  const shipped = Object.hasOwn(SCREEN_RELEASE.files, path) ? SCREEN_RELEASE.files[path] : null;
  if (!shipped) return new Response(response.body, { status: response.status, statusText: response.statusText, headers: containedHeaders(response.headers, "sandbox") });
  const bytes = await response.arrayBuffer();
  if (await sha256(bytes) !== shipped.sha256) {
    return new Response("This computer's screen program is not the one My AX ships, so it was not opened. Restart the computer to get a clean one.", {
      status: 502,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  return new Response(bytes, { headers: { "Content-Type": shipped.type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });
}
