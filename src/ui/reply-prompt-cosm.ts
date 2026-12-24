import type { ReplyPromptOption, ReplyPromptSpec } from "../reply-prompt";
import { replyPromptStripCosm } from "../cosm-surfaces";
import { htmlStringVocab, renderCosmHtml } from "../cosm-effect-ui";
import { parseCosmTile } from "../cosm-tile";
import { answerTones } from "../answer-tone";
import { composerAuraAction } from "./composer-lock-aura";

export interface ReplyPromptMountOptions {
  spec: ReplyPromptSpec;
  tone?: "default" | "danger";
  selected?: string[];
  sliderValue?: number;
  onSend: (value: string) => void;
  onModify: () => void;
  onDismiss: () => void;
}

function escapeAttr(raw: string): string {
  return String(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function hasAllOption(spec: ReplyPromptSpec): boolean {
  return (spec.options ?? []).some((opt) => /\b(do all|yes to all|all of them|both)\b/i.test(opt.label));
}

function showAllOption(spec: ReplyPromptSpec): boolean {
  return (spec.kind === "choice" || spec.kind === "checklist") && (spec.options?.length ?? 0) >= 2 && !hasAllOption(spec);
}

/**
 * Pure TypeScript COSM renderer for ReplyPromptStrip (zero Svelte component).
 * Also exposes `buildReplyPromptCosm` for upstream / Canvas / effect/ui reuse.
 */
export function buildReplyPromptCosm(spec: ReplyPromptSpec, tone: "default" | "danger" = "default"): string {
  return replyPromptStripCosm({
    prompt: spec.prompt,
    tone,
    options: (spec.options ?? []).map((opt, idx) => ({
      id: `opt_${idx}`,
      label: opt.label,
      variant: opt.tone === "primary" || opt.tone === "danger" ? opt.tone : "ghost",
    })),
  });
}

export function renderReplyPromptCosmHtml(
  spec: ReplyPromptSpec,
  tone: "default" | "danger" = "default",
  selected: string[] = [],
  sliderValue = spec.slider?.value ?? spec.slider?.min ?? 0,
): string {
  // Validate/parse via shared COSM pipeline first so every rendered strip stays valid COSM IR.
  void parseCosmTile(buildReplyPromptCosm(spec, tone));
  void htmlStringVocab;
  const h = escapeAttr;
  const aria = tone === "danger" ? "Loop alert actions" : "Suggested reply actions";
  const allLabel = spec.kind === "checklist" ? "Yes to all" : "Do all";
  const allBtn = showAllOption(spec)
    ? `<button type="button" class="reply-prompt-strip__btn" data-tone="all" data-reply-all="" data-cosm-action="__all__">${h(allLabel)}</button>`
    : "";

  let body = "";
  if (spec.kind === "slider" && spec.slider) {
    const unit = spec.slider.unit ?? "";
    body = `<div class="reply-prompt-strip__slider-row">
      <input type="range" class="reply-prompt-strip__range" min="${h(String(spec.slider.min))}" max="${h(String(spec.slider.max))}" step="${h(String(spec.slider.step))}" value="${h(String(sliderValue))}" aria-label="${h(spec.prompt)}" data-cosm-slider="" />
      <span class="reply-prompt-strip__slider-val" data-cosm-slider-val="">${h(`${sliderValue}${unit}`)}</span>
      <button type="button" class="reply-prompt-strip__btn" data-tone="primary" data-cosm-action="__slider__">Set</button>
    </div>`;
  } else if (spec.kind === "checklist") {
    const btns = (spec.options ?? []).map((opt, idx) => {
      const active = selected.includes(opt.value);
      return `<button type="button" class="reply-prompt-strip__btn" data-tone="${active ? "selected" : "ghost"}" aria-pressed="${active ? "true" : "false"}" data-cosm-toggle="${idx}">${active ? "&#10003; " : ""}${h(opt.label)}</button>`;
    }).join("");
    body = `<div class="reply-prompt-strip__actions">${btns}${allBtn}<button type="button" class="reply-prompt-strip__btn" data-tone="primary" data-cosm-action="__checklist__" ${selected.length === 0 ? "disabled" : ""}>Send${selected.length > 0 ? ` (${selected.length})` : ""}</button><button type="button" class="reply-prompt-strip__btn" data-tone="ghost" data-cosm-action="__modify__">Other&#8230;</button></div>`;
  } else {
    const answers = answerTones((spec.options ?? []).map((opt) => opt.label));
    const toneFor = (opt: ReplyPromptOption, idx: number) => {
      if (answers[idx] === "yes") return "yes";
      if (answers[idx] === "no") return "danger";
      // "Deploy it" / "Hold off": still a yes/no question, just worded as an action.
      return spec.kind !== "choice" && opt.tone === "primary" ? "yes" : opt.tone ?? "ghost";
    };
    const btns = (spec.options ?? []).map((opt, idx) =>
      `<button type="button" class="reply-prompt-strip__btn" data-tone="${h(toneFor(opt, idx))}" data-cosm-send="${idx}">${h(opt.label)}</button>`
    ).join("");
    body = `<div class="reply-prompt-strip__actions">${btns}${allBtn}<button type="button" class="reply-prompt-strip__btn" data-tone="ghost" data-cosm-action="__modify__">Modify&#8230;</button></div>`;
  }

  return `<section class="reply-prompt-strip" data-reply-prompt="${h(spec.kind)}" data-strip-tone="${h(tone)}" data-cosm-engine="effect-ui" aria-label="${h(aria)}">
    <div class="reply-prompt-strip__head">
      <span class="reply-prompt-strip__dot" data-kind="${h(spec.kind)}" aria-hidden="true"></span>
      <span class="reply-prompt-strip__prompt">${h(spec.prompt)}</span>
      <button type="button" class="reply-prompt-strip__close" aria-label="Dismiss suggested actions" data-cosm-action="__dismiss__">&#215;</button>
    </div>
    ${body}
  </section>`;
}

/** Tiny preview helper reusing `renderCosmHtml` directly (for Canvas / docs / diagnostics). */
export function renderReplyPromptCosmPreview(spec: ReplyPromptSpec, tone: "default" | "danger" = "default"): string {
  return renderCosmHtml(buildReplyPromptCosm(spec, tone));
}

export function mountReplyPromptCosm(host: HTMLElement, opts: ReplyPromptMountOptions): () => void {
  let selected: string[] = [];
  let sliderValue = opts.spec.slider?.value ?? opts.spec.slider?.min ?? 0;

  let auraCleanup: (() => void) | null = null;
  const paint = () => {
    auraCleanup?.();
    auraCleanup = null;
    host.innerHTML = renderReplyPromptCosmHtml(opts.spec, opts.tone ?? "default", selected, sliderValue);
    const strip = host.querySelector<HTMLElement>(".reply-prompt-strip");
    if (strip) {
      const canvas = document.createElement("canvas");
      canvas.className = "lock-aura-overlay";
      canvas.setAttribute("aria-hidden", "true");
      strip.style.position = "relative";
      strip.insertBefore(canvas, strip.firstChild);
      const act = composerAuraAction(canvas, {
        target: strip,
        surface: "hitl",
        mood: (opts.tone ?? "default") === "danger" ? "error" : "approval",
      });
      auraCleanup = () => act.destroy();
    }
  };
  paint();

  const onClick = (ev: MouseEvent) => {
    const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>("button");
    if (!target || !host.contains(target)) return;
    const action = target.dataset.cosmAction;
    if (action === "__dismiss__") { opts.onDismiss(); return; }
    if (action === "__modify__") { opts.onModify(); return; }
    if (action === "__slider__") {
      opts.onSend(`Set to ${sliderValue}${opts.spec.slider?.unit ?? ""}`);
      return;
    }
    if (action === "__checklist__") {
      if (selected.length) opts.onSend(`Please do: ${selected.join(", ")}`);
      return;
    }
    if (action === "__all__") {
      const items = (opts.spec.options ?? []).map((o) => o.label).filter(Boolean);
      if (!items.length) return;
      const prefix = opts.spec.kind === "checklist" ? "Yes to all" : "Do all of them";
      opts.onSend(`${prefix}: ${items.join(", ")}`);
      return;
    }
    if (target.dataset.cosmToggle !== undefined) {
      const idx = Number(target.dataset.cosmToggle);
      const opt = opts.spec.options?.[idx];
      if (!opt) return;
      selected = selected.includes(opt.value) ? selected.filter((v) => v !== opt.value) : [...selected, opt.value];
      paint();
      return;
    }
    if (target.dataset.cosmSend !== undefined) {
      const idx = Number(target.dataset.cosmSend);
      const opt = opts.spec.options?.[idx];
      if (opt) opts.onSend(opt.value);
    }
  };

  const onInput = (ev: Event) => {
    const el = ev.target as HTMLInputElement | null;
    if (!el || !el.matches("[data-cosm-slider]")) return;
    sliderValue = Number(el.value);
    const valNode = host.querySelector("[data-cosm-slider-val]");
    if (valNode) valNode.textContent = `${sliderValue}${opts.spec.slider?.unit ?? ""}`;
  };

  host.addEventListener("click", onClick);
  host.addEventListener("input", onInput);
  return () => {
    auraCleanup?.();
    auraCleanup = null;
    host.removeEventListener("click", onClick);
    host.removeEventListener("input", onInput);
  };
}
