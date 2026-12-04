export const PIN_SIZES = ["small", "medium", "large", "xlarge"] as const;
export type PinSize = (typeof PIN_SIZES)[number];

const BENTO_SPEC_PATTERN = /^(full|[1-4])x[1-6]$/;

export function parsePinSize(value: unknown): PinSize | null {
  return typeof value === "string" && (PIN_SIZES as readonly string[]).includes(value) ? (value as PinSize) : null;
}

export function parsePinSizeValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if ((PIN_SIZES as readonly string[]).includes(trimmed)) return trimmed;
  return BENTO_SPEC_PATTERN.test(trimmed) ? trimmed : null;
}

export function pinSizeOf(value: unknown): PinSize {
  return parsePinSize(value) ?? "small";
}

export function nextPinSize(size: PinSize): PinSize {
  return PIN_SIZES[(PIN_SIZES.indexOf(size) + 1) % PIN_SIZES.length];
}

export const PIN_SIZE_LABEL: Record<PinSize, string> = { small: "Small", medium: "Wide", large: "Large", xlarge: "XL" };
