import { LOCK_AURA_MOODS, LOCK_AURA_PALETTE, type LockAuraMood } from "./vendor/lock-aura.js";
import {
  readAuraSettings,
  sampleClefAuraMood,
  subscribeAuraSettings,
  writeAuraSettings,
  type AuraMode,
  type AuraSettings,
} from "./aura-settings";

const STATE_MOODS: Array<{ id: LockAuraMood; label: string; color: string }> = [
  { id: "idle", label: "Idle", color: LOCK_AURA_PALETTE.amber || "#C85A17" },
  { id: "thinking", label: "Thinking", color: LOCK_AURA_PALETTE.ochre || "#D49A29" },
  { id: "streaming", label: "Streaming", color: LOCK_AURA_PALETTE.orange || "#F6821F" },
  { id: "tool", label: "Tool bus", color: LOCK_AURA_PALETTE.olive || "#555A3A" },
  { id: "voice", label: "Voice", color: "#E65100" },
  { id: "approval", label: "Needs eye", color: LOCK_AURA_PALETTE.ochre || "#D49A29" },
  { id: "error", label: "Brake", color: LOCK_AURA_PALETTE.crimson || "#B3261E" },
  { id: "synced", label: "Deployed", color: LOCK_AURA_PALETTE.deployed || "#6E7F47" },
];

const EGG_MOODS: Array<{ id: LockAuraMood; label: string; color: string }> = [
  { id: "dvd", label: "DVD corner", color: "#F6821F" },
  { id: "sleep", label: "3 AM watch", color: "#8A847C" },
  { id: "fireworks", label: "Ship flare", color: "#D49A29" },
  { id: "warp", label: "Time-slip", color: "#C85A17" },
  { id: "coffee", label: "Steaming", color: "#E2D7C3" },
];

function esc(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export interface AuraPanelMountOptions {
  getLatestText: () => string;
  hasPendingHitl: () => boolean;
  hasError: () => boolean;
  onClose: () => void;
}

export function mountAuraPanelCosm(host: HTMLElement, opts: AuraPanelMountOptions): () => void {
  let tab: "state" | "eggs" = "state";
  let sampling = false;

  const paint = (cfg: AuraSettings) => {
    const activeMoods = tab === "state" ? STATE_MOODS : EGG_MOODS;
    const readText = sampling
      ? "Sampling @cf/cloudflare/clef-2..."
      : cfg.lastRead
        ? `${cfg.lastRead.model.replace("@cf/cloudflare/", "")} · ${cfg.lastRead.label} (${cfg.lastRead.mood}) · ${Math.round(cfg.lastRead.confidence * 100)}% · ${cfg.lastRead.ms}ms`
        : "No Clef-2 sample yet — runs on settled turns";

    host.innerHTML = `<section class="aura-panel" role="dialog" aria-label="Cosmic Lock Layer controls" data-aura-panel="1" data-cosm-engine="lock-aura">
      <div class="aura-panel__head">
        <div class="aura-panel__title-wrap">
          <span class="aura-panel__tag">COSMIC LOCK LAYER</span>
          <span class="aura-panel__badge" data-mode="${cfg.mode}">${cfg.mode === "auto" ? "AUTO · CLEF-2" : cfg.mode === "pin" ? `PIN · ${esc(cfg.pinnedMood)}` : "STATIC"}</span>
        </div>
        <button type="button" class="aura-panel__close" aria-label="Close aura panel" data-aura-act="close">&#215;</button>
      </div>

      <div class="aura-panel__seg" role="group" aria-label="Aura mode">
        ${(["auto", "pin", "off"] as AuraMode[]).map((m) => `<button type="button" class="aura-panel__seg-btn" data-active="${cfg.mode === m ? "1" : "0"}" data-aura-mode="${m}">${m === "auto" ? "Auto" : m === "pin" ? "Pin" : "Off"}</button>`).join("")}
      </div>

      <div class="aura-panel__toggles">
        <button type="button" class="aura-panel__toggle" role="switch" aria-checked="${cfg.wrapHitl ? "true" : "false"}" data-aura-act="toggle-hitl">
          <span>Include HITL &amp; nudger</span>
          <span class="aura-panel__pill" data-on="${cfg.wrapHitl ? "1" : "0"}"></span>
        </button>
        <button type="button" class="aura-panel__toggle" role="switch" aria-checked="${cfg.clefEnabled ? "true" : "false"}" data-aura-act="toggle-clef">
          <span>Clef-2 mood ring</span>
          <span class="aura-panel__pill" data-on="${cfg.clefEnabled ? "1" : "0"}"></span>
        </button>
      </div>

      <label class="aura-panel__slider">
        <span>Intensity <strong>${Math.round(cfg.intensity * 100)}%</strong></span>
        <input type="range" min="0" max="1" step="0.05" value="${cfg.intensity}" data-aura-range="intensity" aria-label="Aura intensity" />
      </label>

      <label class="aura-panel__slider">
        <span>Border bleed <strong>${cfg.bleed}px</strong></span>
        <input type="range" min="2" max="12" step="1" value="${cfg.bleed}" data-aura-range="bleed" aria-label="Aura border bleed" />
      </label>

      <div class="aura-panel__tabs" role="tablist" aria-label="Mood groups">
        <button type="button" role="tab" aria-selected="${tab === "state" ? "true" : "false"}" class="aura-panel__tab" data-aura-tab="state">State moods (${STATE_MOODS.length})</button>
        <button type="button" role="tab" aria-selected="${tab === "eggs" ? "true" : "false"}" class="aura-panel__tab" data-aura-tab="eggs">Easter eggs (${EGG_MOODS.length})</button>
      </div>

      <div class="aura-panel__grid">
        ${activeMoods.map((m) => `<button type="button" class="aura-panel__mood" data-selected="${cfg.mode === "pin" && cfg.pinnedMood === m.id ? "1" : "0"}" style="--aura-c:${m.color}" data-aura-mood="${m.id}"><span class="aura-panel__dot"></span>${esc(m.label)}</button>`).join("")}
      </div>

      <div class="aura-panel__foot">
        <span class="aura-panel__read" data-aura-read="1">${esc(readText)}</span>
        <button type="button" class="aura-panel__sample" data-aura-act="sample" ${sampling ? "disabled" : ""}>${sampling ? "Sampling..." : "Sample Clef-2"}</button>
      </div>
    </section>`;
  };

  paint(readAuraSettings());
  const unsub = subscribeAuraSettings(paint);

  const onClick = (ev: MouseEvent) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button");
    if (!btn || !host.contains(btn)) return;
    if (btn.dataset.auraAct === "close") { opts.onClose(); return; }
    if (btn.dataset.auraAct === "toggle-hitl") {
      writeAuraSettings({ wrapHitl: !readAuraSettings().wrapHitl });
      return;
    }
    if (btn.dataset.auraAct === "toggle-clef") {
      writeAuraSettings({ clefEnabled: !readAuraSettings().clefEnabled });
      return;
    }
    if (btn.dataset.auraAct === "sample") {
      if (sampling) return;
      sampling = true;
      paint(readAuraSettings());
      void sampleClefAuraMood(opts.getLatestText(), {
        hasPendingHitl: opts.hasPendingHitl(),
        hasError: opts.hasError(),
      }).finally(() => {
        sampling = false;
        paint(readAuraSettings());
      });
      return;
    }
    if (btn.dataset.auraTab === "state" || btn.dataset.auraTab === "eggs") {
      tab = btn.dataset.auraTab;
      paint(readAuraSettings());
      return;
    }
    if (btn.dataset.auraMode === "auto" || btn.dataset.auraMode === "pin" || btn.dataset.auraMode === "off") {
      writeAuraSettings({ mode: btn.dataset.auraMode });
      return;
    }
    const m = btn.dataset.auraMood as LockAuraMood | undefined;
    if (m && (LOCK_AURA_MOODS as readonly string[]).includes(m)) {
      writeAuraSettings({ mode: "pin", pinnedMood: m });
    }
  };

  const onInput = (ev: Event) => {
    const input = ev.target as HTMLInputElement | null;
    if (!input) return;
    if (input.dataset.auraRange === "intensity") {
      writeAuraSettings({ intensity: Number(input.value) });
    } else if (input.dataset.auraRange === "bleed") {
      writeAuraSettings({ bleed: Number(input.value) });
    }
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") opts.onClose();
  };

  host.addEventListener("click", onClick);
  host.addEventListener("input", onInput);
  document.addEventListener("keydown", onKey);
  return () => {
    unsub();
    host.removeEventListener("click", onClick);
    host.removeEventListener("input", onInput);
    document.removeEventListener("keydown", onKey);
  };
}
