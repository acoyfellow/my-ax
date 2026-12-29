import type { Refusal } from "./bloodterm-blocklist";

/** bloodterm's reply format: the JSON length, the JSON, then picture bytes (none here). */
export function packReply(reply: Refusal): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(reply));
  const message = new Uint8Array(4 + json.length);
  new DataView(message.buffer).setUint32(0, json.length, true);
  message.set(json, 4);
  return message.buffer;
}

/** Joins the page's socket to bloodterm's. Messages keep their order, and refused ones are answered here instead. */
export function joinSockets(page: WebSocket, bloodterm: WebSocket, refuse: (message: string) => Promise<Refusal | null>): void {
  const end = (socket: WebSocket) => { try { socket.close(); } catch { return; } };
  const endBoth = () => { end(page); end(bloodterm); };
  // Pictures arrive as binary messages, which would be Blobs otherwise.
  for (const socket of [page, bloodterm]) {
    socket.binaryType = "arraybuffer";
    socket.addEventListener("close", endBoth);
    socket.addEventListener("error", endBoth);
  }
  let earlier = Promise.resolve();
  page.addEventListener("message", ({ data }) => {
    earlier = earlier.then(async () => {
      // bloodterm reads binary messages as text too, so they are checked the same way.
      const refusal = await refuse(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer));
      if (refusal) page.send(packReply(refusal));
      else bloodterm.send(data as string | ArrayBuffer);
    }).catch(endBoth);
  });
  bloodterm.addEventListener("message", ({ data }) => {
    try { page.send(data as string | ArrayBuffer); } catch { endBoth(); }
  });
  bloodterm.accept();
  page.accept();
}
