export const AUTO_REFRESH_DEFAULT_INTERVAL_SEC = 30;
export const AUTO_REFRESH_INTERVAL_OPTIONS_SEC = [30, 10, 5] as const;

export type AutoRefreshIntervalSec = (typeof AUTO_REFRESH_INTERVAL_OPTIONS_SEC)[number];

export interface QueueAutoRefreshState {
  enabled: boolean;
  paused: boolean;
  intervalSec: AutoRefreshIntervalSec;
  secondsRemaining: number;
}

export interface AutoRefreshTickResult {
  nextState: QueueAutoRefreshState;
  shouldPoll: boolean;
}

/**
 * Creates the initial auto-refresh timer state for the Review Queue (30s default).
 */
export function createInitialAutoRefreshState(
  intervalSec: AutoRefreshIntervalSec = AUTO_REFRESH_DEFAULT_INTERVAL_SEC,
  enabled = true
): QueueAutoRefreshState {
  return {
    enabled,
    paused: false,
    intervalSec,
    secondsRemaining: intervalSec,
  };
}

/**
 * Advances the auto-refresh countdown by 1 second.
 * - When disabled or manually paused, preserves `secondsRemaining` and does not poll.
 * - When reaching zero, resets `secondsRemaining` to `intervalSec` and signals `shouldPoll: true`.
 */
export function tickAutoRefreshCountdown(
  state: QueueAutoRefreshState
): AutoRefreshTickResult {
  if (!state.enabled || state.paused) {
    return { nextState: state, shouldPoll: false };
  }

  if (state.secondsRemaining <= 1) {
    return {
      nextState: {
        ...state,
        secondsRemaining: state.intervalSec,
      },
      shouldPoll: true,
    };
  }

  return {
    nextState: {
      ...state,
      secondsRemaining: state.secondsRemaining - 1,
    },
    shouldPoll: false,
  };
}

/**
 * Toggles the Auto-Refresh master switch on or off.
 * Enabling always starts a fresh countdown and clears any manual pause state.
 */
export function toggleAutoRefreshEnabled(
  state: QueueAutoRefreshState
): QueueAutoRefreshState {
  const nextEnabled = !state.enabled;
  return {
    ...state,
    enabled: nextEnabled,
    paused: false,
    secondsRemaining: state.intervalSec,
  };
}

/**
 * Toggles manual pause/resume while preserving the exact remaining countdown seconds.
 * Has no effect when Auto-Refresh is disabled.
 */
export function toggleAutoRefreshPaused(
  state: QueueAutoRefreshState
): QueueAutoRefreshState {
  if (!state.enabled) return state;
  return {
    ...state,
    paused: !state.paused,
  };
}

/**
 * Updates the polling interval (e.g. 30s / 10s / 5s) and resets the countdown.
 */
export function setAutoRefreshInterval(
  state: QueueAutoRefreshState,
  intervalSec: AutoRefreshIntervalSec
): QueueAutoRefreshState {
  return {
    ...state,
    intervalSec,
    secondsRemaining: intervalSec,
  };
}

/**
 * Resets the countdown back to the full interval (e.g. after a manual "Poll Now").
 */
export function resetAutoRefreshCountdown(
  state: QueueAutoRefreshState
): QueueAutoRefreshState {
  return {
    ...state,
    secondsRemaining: state.intervalSec,
  };
}

/**
 * Returns the remaining fraction [0, 1] for rendering a radial or linear countdown indicator.
 */
export function getAutoRefreshRemainingFraction(
  state: QueueAutoRefreshState
): number {
  if (!state.enabled || state.intervalSec <= 0) return 0;
  return Math.max(0, Math.min(1, state.secondsRemaining / state.intervalSec));
}

/**
 * Formats a concise, tabular-friendly status label for the visual countdown indicator.
 */
export function formatAutoRefreshCountdown(
  state: QueueAutoRefreshState,
  isPolling = false
): string {
  if (!state.enabled) return 'Off';
  if (isPolling) return 'Syncing';
  if (state.paused) return `Paused · ${state.secondsRemaining}s`;
  return `${state.secondsRemaining}s`;
}
