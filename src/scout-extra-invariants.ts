export function renderScoutExtraObserversSnippet(): string {
  return `
  if (typeof Storage !== "undefined" && Storage.prototype && typeof Storage.prototype.setItem === "function") {
    const origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (typeof k === "string" && k.startsWith("myax:scout-sent:")) return origSetItem.call(this, k, v);
      const now = performance.now();
      const keyName = String(k || "").slice(0, 48);
      storageWriteTimes.push(now);
      storageWriteKeys.push(keyName);
      while (storageWriteTimes.length && now - storageWriteTimes[0] > 2000) { storageWriteTimes.shift(); storageWriteKeys.shift(); }
      if (storageWriteTimes.length > maxStorageBurst) {
        maxStorageBurst = storageWriteTimes.length;
        lastStorageBurstKey = keyName;
        const counts = {};
        for (const kn of storageWriteKeys) counts[kn] = (counts[kn] || 0) + 1;
        storageWriteTopKeys = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kn, n]) => kn + "x" + n).join(", ");
      }
      return origSetItem.call(this, k, v);
    };
  }

  if (typeof requestAnimationFrame === "function") {
    let lastFrameAt = 0;
    let graceFrames = 2;
    let rafActive = false;
    let rafBudgetUntil = 0;
    const stepRaf = (now) => {
      if (document.visibilityState !== "visible" || now > rafBudgetUntil) {
        rafActive = false;
        lastFrameAt = 0;
        graceFrames = 2;
        return;
      }
      if (graceFrames > 0) {
        graceFrames -= 1;
      } else if (lastFrameAt > 0) {
        const gap = Math.round(now - lastFrameAt);
        if (gap >= 150) {
          rafStallCount += 1;
          if (gap > maxRafGapMs) maxRafGapMs = gap;
        }
      }
      lastFrameAt = now;
      requestAnimationFrame(stepRaf);
    };
    const startRafWindow = (durationMs) => {
      if (document.visibilityState !== "visible") return;
      rafBudgetUntil = Math.max(rafBudgetUntil, performance.now() + durationMs);
      if (rafActive) return;
      rafActive = true;
      lastFrameAt = 0;
      graceFrames = 2;
      requestAnimationFrame(stepRaf);
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") startRafWindow(3000);
    });
    window.addEventListener("pointerdown", () => startRafWindow(2000), { passive: true, capture: true });
    window.addEventListener("keydown", () => startRafWindow(2000), { passive: true, capture: true });
    startRafWindow(4000);
  }

  let layerVoicePrevLastId = "";
  const checkLayerTraceTransition = () => {
    if (location.search !== layerTrackSession) {
      layerTrackSession = location.search;
      sawLiveLayerVoice = false;
      layerTraceLost = false;
      layerVoicePrevLastId = "";
    }
    const assistants = Array.from(document.querySelectorAll("article.msg-assistant[data-id]")).filter((el) => el.getAttribute("data-id") !== "pi-partial");
    const last = assistants.length ? assistants[assistants.length - 1] : null;
    const lastId = last ? (last.getAttribute("data-id") || "") : "";
    const liveVoice = document.querySelector("[data-layer-voice]");
    if (liveVoice) {
      if (!sawLiveLayerVoice) layerVoicePrevLastId = lastId;
      sawLiveLayerVoice = true;
      layerTraceLost = false;
      return;
    }
    if (!sawLiveLayerVoice) return;
    const hasStop = Boolean(document.querySelector("button[aria-label*='Stop' i], [data-turn-active='true']"));
    const hasPartial = Boolean(document.querySelector('article[data-id="pi-partial"]'));
    if (hasStop || hasPartial) return;
    if (!last || !lastId || lastId === layerVoicePrevLastId) {
      // Turn was stopped or cancelled before a new assistant message settled; not a lost trace.
      sawLiveLayerVoice = false;
      layerTraceLost = false;
      return;
    }
    if (last.querySelector("[data-layer-trace].step-group")) {
      sawLiveLayerVoice = false;
      layerTraceLost = false;
    } else {
      layerTraceLost = true;
    }
  };

  if (typeof MutationObserver === "function" && typeof document !== "undefined") {
    let layerCheckTimer = null;
    const scheduleLayerCheck = () => {
      if (layerCheckTimer !== null) return;
      layerCheckTimer = setTimeout(() => {
        layerCheckTimer = null;
        checkLayerTraceTransition();
      }, 250);
    };
    const startLayerObserver = () => {
      if (!document.body) return;
      new MutationObserver(scheduleLayerCheck).observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) startLayerObserver();
    else document.addEventListener("DOMContentLoaded", startLayerObserver, { once: true });
  }

  const findHiddenIframes = () => {
    const hidden = [];
    for (const frame of Array.from(document.querySelectorAll("iframe"))) {
      let node = frame;
      let isHidden = false;
      while (node && node !== document.documentElement) {
        if (node.hasAttribute("hidden") || node.hasAttribute("inert") || node.getAttribute("aria-hidden") === "true") {
          isHidden = true;
          break;
        }
        const st = getComputedStyle(node);
        if (st.display === "none" || st.visibility === "hidden") {
          isHidden = true;
          break;
        }
        node = node.parentElement;
      }
      if (isHidden) hidden.push((frame.getAttribute("title") || frame.getAttribute("src") || "iframe").slice(0, 48));
    }
    return hidden;
  };
  const findBrokenCanvasIframes = () => {
    const broken = [];
    for (const frame of Array.from(document.querySelectorAll("iframe.artifact-card__frame"))) {
      if (frame.closest("[hidden], [inert], [aria-hidden='true']")) continue;
      const st = getComputedStyle(frame);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const rect = frame.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) {
        broken.push((frame.getAttribute("title") || frame.getAttribute("src") || "iframe").slice(0, 48) + " (" + Math.round(rect.width) + "x" + Math.round(rect.height) + ")");
      }
    }
    return broken;
  };

  const findBrowserErrors = () => {
    const msgs = [];
    for (const el of Array.from(document.querySelectorAll(".artifact-browser__err"))) {
      const text = (el.textContent || "").trim();
      if (text) msgs.push(text.slice(0, 140));
    }
    return msgs;
  };
`;
}

export function renderScoutExtraInvariantsSnippet(): string {
  return `
    const browserBannerErrors = findBrowserErrors();
    const browserNetErrors = network.filter((n) => !n.ok && /\\/api\\/computers\\/[^/]+\\/(browser|screen)/.test(n.url));
    checks.push({
      id: "no_browser_errors",
      title: "Live sidebar browser has no error banners or failed container calls",
      severity: "high",
      ok: browserBannerErrors.length === 0 && browserNetErrors.length === 0,
      expected: "0 browser error banners and 0 failed computer browser/screen requests",
      actual: browserBannerErrors.length + " banner(s), " + browserNetErrors.length + " failed call(s)",
      detail: browserBannerErrors.length > 0
        ? browserBannerErrors[0]
        : browserNetErrors.length > 0
          ? browserNetErrors.slice(-2).map((n) => n.method + " " + n.url + " -> " + (n.status || "ERR")).join("; ")
          : "Live browser panels are healthy."
    });
    const brokenCanvasIframes = findBrokenCanvasIframes();
    checks.push({
      id: "no_broken_canvas_iframes",
      title: "Visible canvas panel iframes have non-zero rendered dimensions",
      severity: "high",
      ok: brokenCanvasIframes.length === 0,
      expected: "0 collapsed visible canvas iframes",
      actual: brokenCanvasIframes.length + " collapsed iframe(s)",
      detail: brokenCanvasIframes.length === 0 ? "Visible canvas iframes have valid dimensions." : "Collapsed iframes: " + brokenCanvasIframes.slice(0, 4).join(", ")
    });
    const hiddenIframes = findHiddenIframes();
    checks.push({
      id: "no_hidden_iframes",
      title: "No iframes stay mounted inside hidden or closed panels",
      severity: "high",
      ok: hiddenIframes.length === 0,
      expected: "0 hidden mounted iframes",
      actual: hiddenIframes.length + " hidden iframe(s) (total=" + state.iframeCount + ")",
      detail: hiddenIframes.length === 0 ? "All mounted iframes are in visible surfaces." : "Hidden iframes mounted: " + hiddenIframes.slice(0, 5).join(", ")
    });
    checks.push({
      id: "no_storage_write_storm",
      title: "No synchronous localStorage/sessionStorage write storms (>15 writes / 2s)",
      severity: "high",
      ok: maxStorageBurst <= 15,
      expected: "<= 15 storage writes per 2s window",
      actual: "maxStorageBurst=" + maxStorageBurst + (lastStorageBurstKey ? " (" + lastStorageBurstKey + ")" : "") + (storageWriteTopKeys ? " [" + storageWriteTopKeys + "]" : ""),
      detail: maxStorageBurst <= 15 ? "Storage write rate stays bounded." : "Storage write burst of " + maxStorageBurst + " writes in 2s (last key: " + lastStorageBurstKey + ")."
    });
    checks.push({
      id: "no_raf_stalls",
      title: "UI animation frames stay free of >=250ms main-thread gaps (cross-browser)",
      severity: "medium",
      ok: maxRafGapMs < 250,
      expected: "maxRafGapMs < 250ms",
      actual: "maxRafGapMs=" + maxRafGapMs + "ms (" + rafStallCount + " stalls >=150ms)",
      detail: maxRafGapMs < 250 ? "Frame pacing is healthy." : "Observed rAF stall up to " + maxRafGapMs + "ms."
    });
    checkLayerTraceTransition();
    const unstyledLayerTraces = Array.from(document.querySelectorAll("[data-layer-trace]")).filter((el) => !el.classList.contains("step-group")).length;
    checks.push({
      id: "layer_traces_preserved",
      title: "Layer traces persist post-stream and match step-group tool-call styling",
      severity: "high",
      ok: !layerTraceLost && unstyledLayerTraces === 0,
      expected: "layerTraceLost=false and all [data-layer-trace] use .step-group",
      actual: "layerTraceLost=" + layerTraceLost + ", unstyledLayerTraces=" + unstyledLayerTraces,
      detail: layerTraceLost ? "Live layer trace disappeared after the turn settled." : unstyledLayerTraces > 0 ? unstyledLayerTraces + " layer trace(s) do not use .step-group styling." : "Layer trace lifecycle and styling are consistent."
    });
`;
}
