import { createAlerts, type AlertState } from "./alert-queue";

export { confirmAllowed, promptAllowed } from "./alert-queue";
export type { ConfirmOptions, PromptOptions, ToastTone } from "./alert-queue";

const SHARED_ALERT_STATE_KEY = "__myAxSharedAlertState";
const localAlertState = $state<AlertState>({ queue: [], toasts: [] });

function resolveSharedAlertState(): AlertState {
  if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
    const host = globalThis as unknown as Record<string, AlertState | undefined>;
    if (!host[SHARED_ALERT_STATE_KEY]) {
      host[SHARED_ALERT_STATE_KEY] = localAlertState;
    }
    return host[SHARED_ALERT_STATE_KEY]!;
  }
  return localAlertState;
}

export const alertState = resolveSharedAlertState();

export const { confirmDialog, promptDialog, settleCurrent, notify, dismissToast } = createAlerts(alertState);
