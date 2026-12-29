import {
  PUSH_REGISTRATION_FAILED_MESSAGE,
  registerPushDevice,
  unregisterPushDevice,
  type PushDeviceApi,
  type PushRegistrationState,
  type PushTokenAdapter,
} from './pushCore';

export interface PushRegistrationControllerOptions {
  readonly adapter: PushTokenAdapter;
  readonly api: PushDeviceApi;
  readonly onStateChange?: (state: PushRegistrationState) => void;
}

export interface PushSignOutOutcome {
  readonly hadToken: boolean;
  readonly unregistered: boolean;
}

export interface PushRegistrationController {
  getState(): PushRegistrationState;
  getToken(): string | undefined;
  /** Resets local token/state (and invalidates in-flight work) when the account partition changes. */
  setAccount(accountKey: string | null): void;
  /** Idempotent single-flight registration; concurrent calls share one attempt. */
  register(): Promise<PushRegistrationState>;
  /** Foreground retry/re-validation that never re-prompts denied/unsupported states. */
  refreshOnForeground(): Promise<PushRegistrationState>;
  /** Local-only cleanup used for account switches; never calls the API. */
  reset(): void;
  /** Clears local state, then best-effort unregisters the last known real token. */
  signOut(): Promise<PushSignOutOutcome>;
}

export function createPushRegistrationController(
  options: PushRegistrationControllerOptions,
): PushRegistrationController {
  let state: PushRegistrationState = { status: 'idle' };
  let token: string | undefined;
  let pendingToken: string | undefined;
  let accountKey: string | null = null;
  let generation = 0;
  let inFlight: { generation: number; promise: Promise<PushRegistrationState> } | null = null;

  const unregisterBestEffort = async (
    api: Pick<PushDeviceApi, 'unregisterDevice'>,
    value: string | undefined,
  ): Promise<boolean> => {
    if (!value) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        unregisterPushDevice(api, value),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 2000);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const setState = (next: PushRegistrationState): void => {
    state = next;
    options.onStateChange?.(next);
  };

  const reset = (): void => {
    generation += 1;
    inFlight = null;
    token = undefined;
    pendingToken = undefined;
    if (state.status !== 'idle') setState({ status: 'idle' });
  };

  const register = (): Promise<PushRegistrationState> => {
    if (inFlight && inFlight.generation === generation) return inFlight.promise;
    const requestGeneration = generation;
    setState({ status: 'registering' });

    const run = (async (): Promise<PushRegistrationState> => {
      let result: PushRegistrationState;
      try {
        // Capture the acquired token before the POST so a sign-out racing the
        // request can still best-effort unregister it.
        const guardedAdapter: PushTokenAdapter = {
          async acquireToken() {
            const acquisition = await options.adapter.acquireToken();
            if (requestGeneration === generation && acquisition.status === 'acquired') {
              const trimmed = acquisition.token.trim();
              if (trimmed.length > 0) pendingToken = trimmed;
            }
            return acquisition;
          },
        };
        // Never send a token acquired before an account switch/sign-out reset.
        const guardedApi: Pick<PushDeviceApi, 'registerDevice'> = {
          async registerDevice(platform, token) {
            if (requestGeneration !== generation) return;
            await options.api.registerDevice(platform, token);
            if (requestGeneration !== generation) {
              await unregisterBestEffort(options.api, token);
            }
          },
        };
        result = await registerPushDevice(guardedAdapter, guardedApi);
      } catch {
        result = { status: 'failed', message: PUSH_REGISTRATION_FAILED_MESSAGE };
      }
      if (requestGeneration !== generation) return state;
      pendingToken = undefined;
      if (result.status === 'registered') token = result.token;
      setState(result);
      return result;
    })();

    const flight = { generation: requestGeneration, promise: run };
    flight.promise = run.finally(() => {
      if (inFlight === flight) inFlight = null;
    });
    inFlight = flight;
    return flight.promise;
  };

  const refreshOnForeground = (): Promise<PushRegistrationState> => {
    if (inFlight && inFlight.generation === generation) return inFlight.promise;
    if (state.status === 'denied' || state.status === 'unsupported') {
      return Promise.resolve(state);
    }
    return register();
  };

  const setAccount = (nextAccountKey: string | null): void => {
    const normalized = typeof nextAccountKey === 'string' && nextAccountKey.trim().length > 0
      ? nextAccountKey.trim()
      : null;
    if (normalized === accountKey) return;
    accountKey = normalized;
    reset();
  };

  const signOut = async (): Promise<PushSignOutOutcome> => {
    const currentToken = token !== undefined && token.length > 0
      ? token
      : (pendingToken !== undefined && pendingToken.length > 0 ? pendingToken : undefined);
    reset();
    if (!currentToken) return { hadToken: false, unregistered: false };
    const unregistered = await unregisterBestEffort(options.api, currentToken);
    return { hadToken: true, unregistered };
  };

  return {
    getState: () => state,
    getToken: () => token,
    setAccount,
    register,
    refreshOnForeground,
    reset,
    signOut,
  };
}

/** App wiring after login/restore: partition local state, then start registration best-effort. */
export function activateDriverPush(
  controller: PushRegistrationController,
  accountKey: string | null,
): Promise<PushRegistrationState> {
  controller.setAccount(accountKey);
  return controller.register();
}

/** App wiring on foreground: retry failures/revalidate a known token without re-prompt loops. */
export function refreshDriverPushOnForeground(
  controller: PushRegistrationController,
): Promise<PushRegistrationState> {
  return controller.refreshOnForeground();
}

/**
 * App wiring for sign-out: unregister while the bearer token is still present,
 * but always clear the local session even when the unregister request fails.
 */
export async function signOutPushAndClearSession(
  controller: Pick<PushRegistrationController, 'signOut'>,
  clearSession: () => Promise<void>,
): Promise<PushSignOutOutcome> {
  let outcome: PushSignOutOutcome = { hadToken: false, unregistered: false };
  try {
    outcome = await controller.signOut();
  } finally {
    await clearSession();
  }
  return outcome;
}
