export type ComposerVisualState = "empty" | "single" | "multiline";
export type PrimaryButtonAction = "voice" | "send" | "stop" | "disabled" | "retry" | "error-disabled";

export type ComposerVisualInput = {
  readonly text: string;
  readonly wrapped: boolean;
  readonly hasAttachments: boolean;
  readonly hasFiles: boolean;
  readonly cameraOn: boolean;
};

export type PrimaryActionInput = {
  readonly conn: string;
  readonly sendStatus: string;
  readonly composerEmptyIdle: boolean;
  readonly voiceActive: boolean;
  readonly voiceError?: string | null;
  readonly voiceErrorRetryable?: boolean;
  readonly voiceReconnecting?: boolean;
  readonly uploading?: boolean;
};

export type MultilineCheckInput = {
  readonly text: string;
  readonly currentlyMultiline: boolean;
  readonly scrollHeight: number;
  readonly singleLineHeight: number;
  readonly measuredTextWidthPx: number | null;
  readonly singleLineSlotWidthPx: number | null;
};

const WRAP_TOLERANCE_PX = 6;
const COLLAPSE_HYSTERESIS_PX = 14;

export function deriveComposerVisualState(input: ComposerVisualInput): ComposerVisualState {
  if (
    input.text.includes("\n") ||
    input.wrapped ||
    input.hasAttachments ||
    input.hasFiles ||
    input.cameraOn
  ) {
    return "multiline";
  }
  if (!input.text.trim()) {
    return "empty";
  }
  return "single";
}

export function derivePrimaryAction(input: PrimaryActionInput): PrimaryButtonAction {
  if (input.voiceError) {
    if (input.voiceReconnecting || input.conn === "reconnecting" || input.voiceErrorRetryable === false) {
      return "error-disabled";
    }
    return "retry";
  }
  if (input.conn === "offline") return "retry";
  if (input.conn === "reconnecting" || input.voiceReconnecting || input.uploading) return "disabled";
  if (input.sendStatus === "thinking" || input.sendStatus === "running") return "stop";
  if (input.voiceActive || input.composerEmptyIdle) return "voice";
  return "send";
}

export function shouldStayMultiline(input: MultilineCheckInput): boolean {
  if (!input.text.length) return false;
  if (input.text.includes("\n")) return true;
  if (input.scrollHeight > input.singleLineHeight + WRAP_TOLERANCE_PX) return true;
  if (!input.currentlyMultiline) return false;
  if (
    input.measuredTextWidthPx !== null &&
    input.singleLineSlotWidthPx !== null &&
    input.singleLineSlotWidthPx > 40
  ) {
    return input.measuredTextWidthPx > input.singleLineSlotWidthPx - COLLAPSE_HYSTERESIS_PX;
  }
  return false;
}

export function composerPlaceholder(agentName?: string | null): string {
  const clean = typeof agentName === "string" ? agentName.trim() : "";
  return `Message ${clean || "My AX"}`;
}

export function effectiveComposerSizingText(text: string, placeholder?: string | null): string {
  if (text.length > 0) return text;
  return typeof placeholder === "string" ? placeholder : "";
}
