export const STOP_DOUBLE_CLICK_WINDOW_MS = 300;
export const STOP_IN_FLIGHT_GUARD_MS = 800;

export type StopConfirmState = {
  confirmOpen: boolean;
  stopping: boolean;
  pendingSingleClick: boolean;
};

export type StopClickOutcome = "pending" | "stopped-immediate" | "ignored";

export type StopConfirmController = {
  state(): StopConfirmState;
  handleStopClick(): StopClickOutcome;
  confirm(): boolean;
  cancel(): void;
  onTurnEnded(): void;
  dispose(): void;
};

export type StopConfirmControllerOptions = {
  doubleClickWindowMs?: number;
  inFlightGuardMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
  onStateChange?: (state: StopConfirmState) => void;
  onExecuteStop: () => void | Promise<void>;
};

export function createStopConfirmController(
  options: StopConfirmControllerOptions,
): StopConfirmController {
  const doubleClickWindowMs = options.doubleClickWindowMs ?? STOP_DOUBLE_CLICK_WINDOW_MS;
  const inFlightGuardMs = options.inFlightGuardMs ?? STOP_IN_FLIGHT_GUARD_MS;
  const clock = options.now ?? (() => Date.now());
  const schedule = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const unschedule = options.clearTimer ?? ((id) => clearTimeout(id));

  let confirmOpen = false;
  let stopping = false;
  let pendingSingleClick = false;
  let singleClickTimer: ReturnType<typeof setTimeout> | null = null;
  let guardTimer: ReturnType<typeof setTimeout> | null = null;
  let guardUntil = 0;

  const snapshot = (): StopConfirmState => ({
    confirmOpen,
    stopping,
    pendingSingleClick,
  });

  const emit = () => {
    options.onStateChange?.(snapshot());
  };

  const clearSingleClickTimer = () => {
    if (singleClickTimer !== null) {
      unschedule(singleClickTimer);
      singleClickTimer = null;
    }
  };

  const clearGuardTimer = () => {
    if (guardTimer !== null) {
      unschedule(guardTimer);
      guardTimer = null;
    }
  };

  const executeStop = () => {
    clearSingleClickTimer();
    clearGuardTimer();
    pendingSingleClick = false;
    confirmOpen = false;
    stopping = true;
    guardUntil = clock() + inFlightGuardMs;
    emit();

    guardTimer = schedule(() => {
      guardTimer = null;
      if (stopping && clock() >= guardUntil) {
        stopping = false;
        emit();
      }
    }, inFlightGuardMs);

    try {
      const result = options.onExecuteStop();
      if (result && typeof (result as PromiseLike<void>).then === "function") {
        void Promise.resolve(result).catch(() => undefined);
      }
    } catch {
    }
  };

  return {
    state: snapshot,
    handleStopClick(): StopClickOutcome {
      if (stopping || clock() < guardUntil) {
        return "ignored";
      }
      if (confirmOpen || pendingSingleClick) {
        executeStop();
        return "stopped-immediate";
      }
      pendingSingleClick = true;
      emit();
      singleClickTimer = schedule(() => {
        singleClickTimer = null;
        if (!pendingSingleClick || stopping) return;
        pendingSingleClick = false;
        confirmOpen = true;
        emit();
      }, doubleClickWindowMs);
      return "pending";
    },
    confirm(): boolean {
      if (!confirmOpen || stopping || clock() < guardUntil) return false;
      executeStop();
      return true;
    },
    cancel() {
      const changed = confirmOpen || pendingSingleClick;
      clearSingleClickTimer();
      pendingSingleClick = false;
      confirmOpen = false;
      if (changed) emit();
    },
    onTurnEnded() {
      const changed = confirmOpen || pendingSingleClick || stopping;
      clearSingleClickTimer();
      clearGuardTimer();
      pendingSingleClick = false;
      confirmOpen = false;
      stopping = false;
      guardUntil = 0;
      if (changed) emit();
    },
    dispose() {
      clearSingleClickTimer();
      clearGuardTimer();
      pendingSingleClick = false;
      confirmOpen = false;
      stopping = false;
      guardUntil = 0;
    },
  };
}
