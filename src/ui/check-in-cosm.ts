import { checkInCosm } from "../cosm-surfaces";
import { renderCosmHtml } from "../cosm-effect-ui";

export function buildCheckInCosm(input: {
  summary: string;
  checkedAt: string;
  version: string;
  bucketLabel: string;
  bucketTotal: number;
  tone: "good" | "warn" | "bad";
}): string {
  return checkInCosm(input);
}

export function renderCheckInCosmCard(input: {
  summary: string;
  checkedAt: string;
  version: string;
  bucketLabel: string;
  bucketTotal: number;
  tone: "good" | "warn" | "bad";
}): string {
  return renderCosmHtml(buildCheckInCosm(input));
}
