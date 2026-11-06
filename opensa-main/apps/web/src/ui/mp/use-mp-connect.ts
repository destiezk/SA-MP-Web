import type { MpConnectOptions, MpStatus } from '@opensa/game/plugins/mp/mp-connection';

import { useCallback, useEffect, useRef, useState } from 'react';

import { type ConnectionSettings, validateConnection } from './connection-settings';

const STATUS_POLL_MS = 300;
const RETRY_DELAY_MS = 6_000;
const MAX_RETRIES = 3;

export interface ConnectionHandle {
  connect(options: MpConnectOptions): Promise<void>;
  /** The RPC 130 denial reason of the last connect (null when none) — a non-null denial is final and never retried here. */
  deniedReasonOf?: () => null | string;
  disconnect(): void;
  status(): MpStatus;
}

/** Three retries belong to one explicit attempt; cancellation invalidates pending completions. */
export function useMpConnect(
  mp: ConnectionHandle,
  settings: ConnectionSettings,
): {
  cancelRetries: () => void;
  connect: () => void;
  disconnect: () => void;
  error: string;
  pending: boolean;
  retrying: boolean;
  status: MpStatus;
} {
  const [status, setStatus] = useState(() => mp.status());
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const stateRef = useRef({
    active: false,
    attempts: 0,
    inFlight: false,
    lastAttemptAt: 0,
    timer: null as null | number,
    version: 0,
  });

  const cancelRetries = useCallback((): void => {
    const state = stateRef.current;
    state.active = false;
    state.attempts = 0;
    state.inFlight = false;
    state.version++;
    if (state.timer !== null) window.clearTimeout(state.timer);
    state.timer = null;
    setPending(false);
    setRetrying(false);
    setError('');
  }, []);

  const attempt = useCallback(
    (retry: boolean): void => {
      const state = stateRef.current;
      if (state.inFlight || mp.status().connection !== 'closed') return;
      const result = validateConnection(settingsRef.current, {
        protocol: window.location.protocol,
        rtcSupported: typeof window.RTCPeerConnection === 'function',
      });
      if (result.error !== undefined) {
        state.active = false;
        setError(result.error);

        return;
      }
      if (!retry) state.attempts = 0;
      state.active = true;
      state.inFlight = true;
      state.lastAttemptAt = Date.now();
      const version = ++state.version;
      setError('');
      setPending(true);
      // Promise.resolve also catches implementations that throw before returning their promise.
      void Promise.resolve()
        .then(() => {
          if (state.version !== version) return;

          return mp.connect(result.options);
        })
        .catch((reason: unknown) => {
          if (state.version !== version) return;
          state.active = false;
          setError(reason instanceof Error ? reason.message : String(reason));
        })
        .finally(() => {
          if (state.version !== version) return;
          state.inFlight = false;
          setPending(false);
          setStatus(mp.status());
        });
    },
    [mp],
  );

  useEffect(() => {
    const state = stateRef.current;
    const poll = window.setInterval(() => {
      const next = mp.status();
      setStatus(next);
      // RakNet can be online before PlayerInit accepts the nickname.
      if (
        next.connection === 'online' &&
        ['classSelection', 'init', 'spawned', 'spawnRequested', 'wasted'].includes(next.session)
      )
        state.active = false;
      if (!state.active || state.inFlight || state.timer !== null || next.connection !== 'closed') return;
      // A structured RPC 130 denial (deniedReasonOf, null when none) is final: surface the detail, never retry —
      // any continuation is the facade's own reconnect policy. The string fallback only serves handles that
      // predate the structured read; the real connection always reports through it.
      const denial = mp.deniedReasonOf?.() ?? null;
      if (denial !== null) {
        state.active = false;
        setError(next.detail);

        return;
      }
      const refused =
        next.detail === 'server disconnected' ||
        (mp.deniedReasonOf === undefined && next.detail === 'server denied: bad name or name in use');
      if (!refused || Date.now() - state.lastAttemptAt >= 30_000) {
        state.active = false;

        return;
      }
      if (state.attempts >= MAX_RETRIES) {
        state.active = false;
        setError('Connection refused after 3 retries. Check the nickname or try again later.');

        return;
      }
      state.attempts++;
      setRetrying(true);
      const version = state.version;
      state.timer = window.setTimeout(() => {
        state.timer = null;
        setRetrying(false);
        if (state.active && state.version === version) attempt(true);
      }, RETRY_DELAY_MS);
    }, STATUS_POLL_MS);

    return (): void => {
      window.clearInterval(poll);
      if (state.timer !== null) window.clearTimeout(state.timer);
      state.timer = null;
      state.active = false;
      state.version++;
    };
  }, [attempt, mp]);

  return {
    cancelRetries,
    connect: (): void => {
      if (stateRef.current.inFlight || mp.status().connection !== 'closed') return;
      cancelRetries();
      attempt(false);
    },
    disconnect: (): void => {
      cancelRetries();
      mp.disconnect();
      setStatus(mp.status());
    },
    error,
    pending,
    retrying,
    status,
  };
}
