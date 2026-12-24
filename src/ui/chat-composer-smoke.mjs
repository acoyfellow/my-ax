#!/usr/bin/env node
import { readFileSync } from "node:fs";

const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
const betaPage = readFileSync(new URL("../../src/views/BetaPage.tsx", import.meta.url), "utf8");
const appCss = readFileSync(new URL("../../src/styles/app.css", import.meta.url), "utf8");

function assertIncludes(haystack, needle, label) {
  if (!haystack.includes(needle)) {
    throw new Error(`${label}: missing ${JSON.stringify(needle)}`);
  }
}

function assertNotIncludes(haystack, needle, label) {
  if (haystack.includes(needle)) {
    throw new Error(`${label}: unexpected ${JSON.stringify(needle)}`);
  }
}

assertIncludes(chat, 'm.role === "user" && isScheduledJobRunMessage(m.content) ? "Job"', "scheduled job injects are labeled Job, not You");
assertIncludes(chat, 'if (composerLocked && wsState.status !== "done") return wsState.status;', "composer collapses completed turns back to Send");
assertIncludes(chat, 'return "idle";', "composer falls back to Send after completed turns");
assertIncludes(chat, 'aria-label={primaryAction === "retry" ? (voiceError ? "Voice error — tap to reconnect" : "Offline — tap to retry") : primaryAction === "error-disabled" ? "Voice unavailable" : primaryAction === "disabled" ? "Connecting…" : primaryAction === "stop" ? "Cancel message" : primaryAction === "voice" ? (voiceEnabled ? "End voice conversation" : "Start voice conversation") : "Send message"}', "composer single button covers voice, send, stop, disabled, retry, and error-disabled");
assertNotIncludes(chat, 'class="voice-mode-button grok-composer__circle"', "duplicate mic button is removed");
assertIncludes(chat, 'data-composer-state={composerVisualState}', "composer exposes explicit empty, single, and multiline states");
assertIncludes(chat, 'data-primary-action={primaryAction}', "composer exposes primary button action");
// Voice mode (#1 C1): hands-free & server-driven. The client input is disabled
// and NO client-side transcript is shown while voice is active.
assertIncludes(chat, '{#if voiceError}', "voice error renders exclusively in the composer input slot");
assertIncludes(chat, '{:else if voiceEnabled}', "voice mode renders a distinct hands-free state");
assertIncludes(chat, 'class="voice-mode-active"', "voice mode shows an audio-active affordance");
assertIncludes(chat, 'class="voice-mode-active__interim"', "voice mode renders live streaming interim words as the user speaks");
assertIncludes(chat, '{:else if voiceStarting || voiceReconnecting}', "voice connecting/reconnecting renders exclusively in the composer input slot");
assertIncludes(chat, '{:else}\n                {#if pendingFiles.length > 0', "the text input is mutually exclusive with voice active, connecting, and error states");
assertNotIncludes(chat, 'class="voice-mode-interim"', "the old client-side interim transcript strip must be gone");
assertNotIncludes(chat, '/entries?after=', "the chat screen never drains the D1 copy to draw a transcript");
assertNotIncludes(chat, 'mergeTranscript(', "the chat screen never merges two transcript copies");
assertNotIncludes(chat, 'function restoreD1History(', "the D1 transcript restore path is gone from the screen");
assertIncludes(chat, 'messages = annotateTurnDurations(boundToSession([...thinkViews, ...liveViews], sessionId));', "a frozen Think chat draws its own replay as-is, plus only the live turn when opened mid-turn");
// #10 webcam vision: camera capture routes through the shared upload path so a
// frame becomes a normal (removable) attachment the agent can see.
// Consolidated composer input: a single "+" menu (Add file / Camera) replaces the
// separate attach + camera buttons. When the camera is on, the button becomes a
// direct capture-frame control.
assertIncludes(chat, 'data-plus-button="1"', "composer exposes a single + menu button");
assertIncludes(chat, 'onclick={plusAddFile}', "the + menu has an Add file item");
assertIncludes(chat, 'onclick={plusCamera}', "the + menu has a Camera item");
assertIncludes(chat, 'data-camera-button="1"', "an active camera exposes a capture-frame control");
assertIncludes(chat, 'onclick={captureFrame}', "the active-camera button captures a frame");
assertIncludes(chat, 'await addImageFile(new File([blob], frameFilename()', "a captured frame is attached via the shared upload path");
assertIncludes(chat, 'getUserMedia({ video: { facingMode: "user" }, audio: false })', "camera opens video-only in an explicit gesture (privacy)");
assertIncludes(chat, 'data-camera-preview="1"', "a live preview shows what will be captured before sending");
// #1 C2: turn-boundary chime wired on the voice statuschange edge.
// The chime controller lives in ./chat-voice-status.ts (Slice A extraction).
const voiceStatusModule = readFileSync(new URL("./chat-voice-status.ts", import.meta.url), "utf8");
assertIncludes(chat, 'chime.onStatus(status)', "voice statuschange drives the turn-boundary chime");
assertIncludes(voiceStatusModule, 'chimeForTransition(prev, next)', "chime fires only on a status edge");
// iOS zero-bounce: the live composer textarea is never collapsed to height:auto.
assertNotIncludes(chat, 'style.height = "auto"', "autoGrow must not collapse the live textarea (iOS typing bounce)");
assertIncludes(chat, 'composerSizer.measure(inputEl', "autoGrow measures through the off-screen mirror sizer");
assertNotIncludes(chat, 'data-[status=done]', "composer must not carry dedicated done/checkmark styling");
assertNotIncludes(chat, '{:else if sendStatus === "done"}', "composer must not render a done/checkmark branch");
assertNotIncludes(chat, 'stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">\n                <polyline points="20 6 9 17 4 12" />', "composer must not render a checkmark as its action glyph");

for (const marker of ['CONNECTOR_REAUTH_REQUIRED', 'my_ax_connector_reauth']) {
  const index = chat.indexOf(marker);
  if (index === -1) throw new Error(`connector reauth path missing ${marker}`);
  const windowText = chat.slice(index, index + 450);
  assertNotIncludes(windowText, 'settings-open', `connector reauth ${marker} must not auto-open Settings`);
}
assertIncludes(chat, 'class="connector-banner__cta"', "connector reauth banner keeps an explicit owner CTA");
assertIncludes(chat, 'Authorization failed for ${connector}. Tap "Authorize" to try again.', "OAuth callback toast does not reflect raw provider reason text");
assertNotIncludes(chat, 'Authorization failed for ${connector}${reason', "OAuth callback toast must not include raw reason query text");
// FR-1: interactive artifacts can post an answer back to the chat composer.
assertIncludes(chat, 'my-ax:artifact-submit', "chat listens for artifact form submissions");
// Anti-spoof (source must be a live surface iframe) is enforced + unit-tested in surface-bridge.ts.
assertIncludes(chat, 'surfaceBridge.handleMessage(event.source, event.data)', "artifact submits are accepted only from live artifact iframes (anti-spoof via SurfaceBridge)");
assertIncludes(chat, 'window.addEventListener("message", onArtifactMessage)', "the artifact message bridge is wired");

// FR-2: a silently-stalled turn (socket healthy, no frames) must self-recover
// into a truthful, non-destructive retry affordance instead of locking forever.
assertIncludes(chat, "TURN_STALL_MS", "a turn-stall threshold exists");
assertIncludes(chat, "pushError(stallMessage(verdict)", "stalled turn surfaces the shared failure notice");
assertIncludes(chat, "lastTurnFrameAt", "the watchdog tracks the last turn frame time");

assertIncludes(appCss, '.connector-banner[data-state="upstream-auth"]', "connector upstream-auth banner state is visibly styled (in the compiled stylesheet)");
assertNotIncludes(appCss, '#send', "global CSS must not define stale #send composer selectors");
assertNotIncludes(appCss, '#theme-cycle', "global CSS must not define stale #theme-cycle selectors");
// Robust app frame (device-agnostic; no per-device padding hacks).
// 1) The BASE shell is a fixed, full-viewport box that can't be scroll-offset
//    and carries NO explicit height in the base rule: a fixed box with inset:0
//    already sizes to the full cover viewport, and adding a height there
//    over-constrains the block axis so `bottom` is ignored and the frame ends
//    ~34px short on iOS Safari (the original white-bar bug). Height lives ONLY
//    in the standalone override (see 1b). See ios-safe-area-frame.test.mjs.
assertIncludes(appCss, 'position: fixed;', "app-viewport frame must be position:fixed so it cannot be scroll-offset");
{
  const av = appCss.indexOf('.app-viewport {');
  const block = appCss.slice(av, av + 200);
  if (!/position:\s*fixed/.test(block) || !/inset:\s*0/.test(block)) {
    throw new Error("the .app-viewport frame must be position:fixed; inset:0");
  }
  if (/height:/.test(block)) {
    throw new Error("the BASE .app-viewport rule must NOT set an explicit height (inset:0 already fills the cover viewport in Safari; a base height reopens the iOS Safari white bar). Standalone height belongs in the display-mode:standalone override only.");
  }
}
// 1b) INSTALLED-PWA fix: position:fixed inset:0 already fills the cover viewport
//     (full screen incl. the home-indicator region) in a chromeless standalone
//     PWA. Adding an explicit height to inset:0 over-constrains the block axis
//     and reopens the home-indicator white bar. So standalone must NOT set a
//     height override; the composer's env(safe-area-inset-bottom) padding is
//     the single home-indicator reservation.
{
  const media = appCss.indexOf('@media (display-mode: standalone) {');
  if (media >= 0) {
    const block = appCss.slice(media, media + 220);
    if (/\.app-viewport\s*{[^}]*height\s*:/.test(block)) {
      throw new Error("REGRESSION: standalone .app-viewport must NOT set an explicit height; inset:0 already fills the cover viewport and a height override reopens the installed-PWA home-indicator white bar");
    }
  }
}
// 2) The chat mount fills its slot so the composer footer sits at the bottom.
assertIncludes(appCss, '#svelte-hono-chat-root {', "chat mount must be made a filling flex child (unbroken h-full chain)");
{
  // The mount rule is load-bearing for the footer position: require the actual
  // fill declarations, not just the selector, so silently dropping them fails.
  const i = appCss.indexOf('#svelte-hono-chat-root {');
  const block = appCss.slice(i, i + 160);
  for (const decl of ['flex: 1 1 0%;', 'min-height: 0;', 'display: flex;', 'flex-direction: column;']) {
    if (!block.includes(decl)) throw new Error(`chat mount fill rule must include ${JSON.stringify(decl)}`);
  }
}
// /beta single-root mount: sits directly under body.app-viewport (fixed, NOT a
// flex container), so it needs an explicit height:100% — flex:1 can't fill a
// non-flex parent. Without this the composer floats mid-screen on an empty
// thread and <body> (not <main>) owns scroll on a long one.
assertIncludes(appCss, '#svelte-hono-beta-root {', "beta mount must have a definite-height rule (unbroken h-full chain)");
{
  const i = appCss.indexOf('#svelte-hono-beta-root {');
  const block = appCss.slice(i, i + 160);
  for (const decl of ['height: 100%;', 'min-height: 0;', 'display: flex;', 'flex-direction: column;']) {
    if (!block.includes(decl)) throw new Error(`beta mount fill rule must include ${JSON.stringify(decl)}`);
  }
}
// The single-root app embed must forward wrapperClass="contents" so the generic
// mount wrapper does not re-break the height chain the CSS rule depends on.
assertIncludes(betaPage, 'hydrateAs="beta"', "BetaPage mounts the single-root app embed");
{
  const i = betaPage.indexOf('hydrateAs="beta"');
  const around = betaPage.slice(Math.max(0, i - 160), i + 200);
  if (!around.includes('wrapperClass="contents"')) throw new Error("app embed must forward wrapperClass=\"contents\"");
}
// ...and SvelteEmbed must actually apply that class to the mount wrapper.
// Forwarding the prop is useless if the wrapper hardcodes/drops the class,
// which would silently re-break the height chain while this smoke stays green.
{
  const svelteEmbed = readFileSync(new URL("./SvelteEmbed.tsx", import.meta.url), "utf8");
  if (!/<div class=\{wrapperClass\} dangerouslySetInnerHTML=/.test(svelteEmbed)) {
    throw new Error("SvelteEmbed must apply wrapperClass to its mount wrapper");
  }
}
// 3) Composer padding is a single device-adaptive rule: max(base, real inset).
//    0 on desktop / macOS PWA (no curvature), the true inset on notched iOS.
assertIncludes(appCss, 'padding-bottom: max(0.625rem, env(safe-area-inset-bottom));', "composer padding must be a single max(base, env-inset) rule");
assertNotIncludes(appCss, 'env(safe-area-inset-bottom) + 45px', "the hardcoded +45px composer hack must be gone");
assertNotIncludes(appCss, '@media (display-mode: standalone), (pointer: coarse) {', "composer padding must not be gated on display-mode/pointer heuristics");
// 4) Landscape notch/rounded-corner clearance: both the app bar and composer
//    must reserve the horizontal safe-area insets (0 on non-notched devices).
for (const [sel, span] of [['.safe-area-appbar {', 480], ['.safe-area-composer {', 480]]) {
  const i = appCss.indexOf(sel);
  if (i < 0) throw new Error(`missing ${sel}`);
  const block = appCss.slice(i, i + span);
  if (!/padding-left:\s*max\([^;]*env\(safe-area-inset-left\)/.test(block) ||
      !/padding-right:\s*max\([^;]*env\(safe-area-inset-right\)/.test(block)) {
    throw new Error(`${sel} must reserve env(safe-area-inset-left/right) for landscape notch clearance`);
  }
}

// 4) + and Send must not move when the composer wraps. They differ in size, so
//    both slots share one row height equal to Send and center inside it.
{
  const rule = (selector, from = 0) => {
    const at = chat.indexOf(`${selector} {`, from);
    if (at < 0) throw new Error(`missing composer rule: ${selector}`);
    return chat.slice(at, chat.indexOf("}", at));
  };
  for (const slot of ["left", "right"]) {
    const block = rule(`\n  .grok-composer__${slot}`);
    if (!block.includes("min-height: var(--composer-action-row);") || !block.includes("align-items: center;")) {
      throw new Error(`REGRESSION: .grok-composer__${slot} must center in --composer-action-row or the button shifts when the composer wraps`);
    }
  }
  const px = (block, prop) => Number(block.match(new RegExp(`(?:^|[\\s;{])${prop}:\\s*(\\d+)px`))?.[1]);
  const pairs = [
    ["base", "\n  .grok-composer", "\n  .grok-composer__primary"],
    ["touch", "\n    .grok-composer", "\n    .grok-composer__primary"],
    ["voice", '\n  .grok-composer[data-voice-live="1"]', '\n  .grok-composer[data-voice-live="1"] .grok-composer__primary'],
    ["voice touch", '\n    .grok-composer[data-voice-live="1"]', '\n    .grok-composer[data-voice-live="1"] .grok-composer__primary'],
  ];
  for (const [name, row, button] of pairs) {
    const rowPx = px(rule(row), "--composer-action-row");
    const buttonPx = px(rule(button), "height");
    if (!rowPx || rowPx !== buttonPx) {
      throw new Error(`REGRESSION: ${name} --composer-action-row (${rowPx}px) must equal the Send button height (${buttonPx}px)`);
    }
  }
}

console.log("✓ chat composer smoke: fixed frame, filling chat mount, device-adaptive composer padding");
assertIncludes(chat, "if (progressEligible(turnState) || piBusy || sessionTurnLocksComposer(remoteTurn)) showThinking();", "an old-engine chat reopened mid-turn shows the thinking spinner from the server's turn state");
assertIncludes(chat, "const isLoadPin = Boolean(options.forcePinBottom || pendingLoadPin || bootstrapPending || resumingExistingSession || sessionResumeVisible);", "new-engine updates detect initial load and session switch pins");
assertIncludes(chat, "const followLatest = isLoadPin || isLogPinned();", "new-engine updates only follow the latest message when the owner is already at the bottom or the chat is just opening");
assertIncludes(chat, "else if (followLatest) {\n      queueScrollToBottom();", "new-engine updates never force-scroll an owner who scrolled up");
assertIncludes(chat, "await refreshRemoteTurn();\n    if (sessionTurnLocksComposer(remoteTurn)) {\n      turnStallSurfaced = false;", "the stall notice asks the server first and stays quiet while the server turn is still running");
