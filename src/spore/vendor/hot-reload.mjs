const VERSION_HEADER = "x-spore-version";
const EXPOSE_HEADER = "access-control-expose-headers";
const FALLBACK_VERSION = "dev-local";
const RAIL_SCRIPT_MARKER = "data-spore-rail-live";
const RAIL_EVENT_NAME = "rail";
const SSE_CONTENT_TYPE = "text/event-stream";
const HEARTBEAT_MS = 25_000;
const NO_BODY_STATUSES = new Set([101, 204, 205, 304]);
const ENC = new TextEncoder();

function normalizeVersion(version) {
  const value = typeof version === "string" ? version.trim() : "";
  return value === "" ? FALLBACK_VERSION : value;
}

function normalizeBoxName(boxName) {
  const value = String(boxName ?? "").trim();
  return value === "" ? "default" : value;
}

function parseExposeList(raw) {
  return String(raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function jsString(value) {
  return JSON.stringify(String(value ?? ""))
    .replaceAll("<", String.raw`\u003c`)
    .replaceAll(">", String.raw`\u003e`)
    .replaceAll("&", String.raw`\u0026`);
}

function lastMatchIndex(source, pattern) {
  const re = new RegExp(pattern, "gi");
  let index = -1;
  let match = re.exec(source);
  while (match !== null) {
    index = match.index;
    match = re.exec(source);
  }
  return index;
}

function railScript({ boxName, releaseId }) {
  const box = normalizeBoxName(boxName);
  const base = "/live/" + encodeURIComponent(box);
  return [
    '<script data-spore-rail-live="1">',
    "(function(){",
    "var current=" + jsString(releaseId) + ";",
    "var url=" + jsString(base + "/__rail_events") + ";",
    "var wsPath=" + jsString(base + "/__rail_ws") + ";",
    "var es=null;var ws=null;var fell=false;",
    "function soften(){",
    "document.documentElement.style.transition='opacity 160ms ease';",
    "document.documentElement.style.opacity='0.35';",
    "setTimeout(function(){location.reload();},160);",
    "}",
    "function consider(raw){",
    "try{",
    "var next=JSON.parse(raw);",
    "var id=next&&next.releaseId?String(next.releaseId):'';",
    "if(id&&current&&id!==current){if(es){es.close();}if(ws){ws.close();}soften();return;}",
    "if(id&&!current){current=id;}",
    "}catch(ignored){}",
    "}",
    "try{",
    "var wsUrl=(location.protocol==='https:'?'wss:':'ws:')+String.fromCharCode(47,47)+location.host+wsPath;",
    "ws=new WebSocket(wsUrl);",
    "ws.addEventListener('message',function(ev){consider(ev.data);});",
    "ws.addEventListener('error',fallback);",
    "ws.addEventListener('close',fallback);",
    "}catch(ignored){fallback();}",
    "function fallback(){",
    "if(fell){return;}fell=true;",
    "try{",
    "es=new EventSource(url);",
    "es.addEventListener('" + RAIL_EVENT_NAME + "',function(ev){consider(ev.data);});",
    "}catch(ignored){}",
    "}",
    "window.addEventListener('pagehide',function(){if(es){es.close();}if(ws){ws.close();}});",
    "})();",
    "</script>",
  ].join("");
}

export class RailWsHub {
  #clients = new Set();

  #frame({ box, releaseId, version }) {
    return JSON.stringify({
      type: "rail",
      box,
      releaseId: String(releaseId ?? ""),
      version: normalizeVersion(version),
      at: Date.now(),
    });
  }

  attach(socket, { box, releaseId, version } = {}) {
    if (!socket || typeof socket.send !== "function") {return false;}
    const drop = () => {
      this.#clients.delete(socket);
    };
    if (typeof socket.addEventListener === "function") {
      socket.addEventListener("close", drop);
      socket.addEventListener("error", drop);
    }
    this.#clients.add(socket);
    try {
      socket.send(this.#frame({ box, releaseId, version }));
    } catch {
      drop();
      return false;
    }
    return true;
  }

  broadcast({ box, releaseId, version } = {}) {
    const raw = this.#frame({ box, releaseId, version });
    const total = this.#clients.size;
    let delivered = 0;
    let pruned = 0;
    for (const socket of [...this.#clients]) {
      try {
        socket.send(raw);
        delivered += 1;
      } catch {
        this.#clients.delete(socket);
        pruned += 1;
      }
    }
    return { delivered, pruned, total };
  }

  size() {
    return this.#clients.size;
  }
}

export function resolveDeployVersion(env) {
  const metadata = env?.CF_VERSION_METADATA;
  const id = metadata && typeof metadata.id === "string" ? metadata.id.trim() : "";
  if (id !== "") {return id;}
  const declared = typeof env?.SPORE_VERSION === "string" ? env.SPORE_VERSION.trim() : "";
  if (declared !== "") {return declared;}
  return FALLBACK_VERSION;
}

export function stampVersionHeader(response, version) {
  if (!response || typeof response !== "object") {return response;}
  if (response.status === 101) {return response;}
  const resolved = normalizeVersion(version);
  const headers = new Headers(response.headers ?? undefined);
  headers.set(VERSION_HEADER, resolved);
  const expose = parseExposeList(headers.get(EXPOSE_HEADER));
  const alreadyExposed = expose.some((entry) => entry.toLowerCase() === VERSION_HEADER);
  if (!alreadyExposed) {expose.push(VERSION_HEADER);}
  headers.set(EXPOSE_HEADER, expose.join(", "));
  const body = NO_BODY_STATUSES.has(response.status) ? null : response.body;
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

export function injectRailLiveReloadHtml(html, { boxName, releaseId } = {}) {
  if (typeof html !== "string") {return html;}
  if (html.indexOf(RAIL_SCRIPT_MARKER) !== -1) {return html;}
  const hasBody = /<body/i.test(html);
  const hasHtmlClose = /<\/html/i.test(html);
  if (!hasBody && !hasHtmlClose) {return html;}
  const script = railScript({ boxName, releaseId });
  const bodyClose = lastMatchIndex(html, "</body");
  if (bodyClose !== -1) {return html.slice(0, bodyClose) + script + html.slice(bodyClose);}
  const htmlClose = lastMatchIndex(html, "</html");
  if (htmlClose !== -1) {return html.slice(0, htmlClose) + script + html.slice(htmlClose);}
  return html + script;
}

export function createRailEventStream({ boxName, releaseId, version, signal } = {}) {
  const box = normalizeBoxName(boxName);
  const payload = {
    box,
    releaseId: String(releaseId ?? ""),
    version: normalizeVersion(version),
    at: Date.now(),
  };
  const initial = "event: " + RAIL_EVENT_NAME + "\ndata: " + JSON.stringify(payload) + "\n\n";
  let heartbeat = null;
  const stop = () => {
    if (heartbeat !== null) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(ENC.encode(initial));
      if (signal && typeof signal.addEventListener === "function") {
        if (signal.aborted) {
          controller.close();
          return;
        }
        signal.addEventListener(
          "abort",
          () => {
            stop();
            try {
              controller.close();
            } catch {}
          },
          { once: true },
        );
      }
      if (typeof setInterval === "function") {
        heartbeat = setInterval(() => {
          try {
            controller.enqueue(ENC.encode(": ping " + String(Date.now()) + "\n\n"));
          } catch {
            stop();
          }
        }, HEARTBEAT_MS);
        if (heartbeat && typeof heartbeat.unref === "function") {heartbeat.unref();}
      }
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": SSE_CONTENT_TYPE,
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-spore-version": normalizeVersion(version),
    },
  });
}
