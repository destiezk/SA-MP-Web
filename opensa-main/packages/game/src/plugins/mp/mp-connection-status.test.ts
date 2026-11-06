import { describe, expect, it } from 'vitest';

import type { MpConnectionState } from './mp-connection';

import { bytesPerCall } from '../../diagnostics/alloc-probe';
import { MpConnection } from './mp-connection';

/** `MpConnection` in worker mode (the browser path) over a facade whose status the test controls. */
function workerConnection(): { connection: MpConnection; set: (patch: Partial<WorkerStatus>) => void } {
  const connection = new MpConnection();
  let status: WorkerStatus = { connection: 'online', detail: '', players: 15, session: 'spawned' };
  (connection as unknown as { worker: unknown }).worker = { status: (): WorkerStatus => status };

  return {
    connection,
    set: (patch): void => {
      status = { ...status, ...patch };
    },
  };
}

interface WorkerStatus {
  connection: MpConnectionState;
  detail: string;
  players: number;
  session: string;
}

describe('MpConnection.status() identity', () => {
  describe('negative cases', () => {
    it('returns a NEW object as soon as any one field changes (so a React state hook still re-renders)', () => {
      const { connection, set } = workerConnection();
      const first = connection.status();
      for (const patch of [
        { connection: 'closed' },
        { detail: 'server disconnected' },
        { players: 16 },
        { session: 'wasted' },
      ] as const) {
        set(patch);
        const next = connection.status();
        expect(next).not.toBe(first);
        expect(next).toEqual({ connection: 'online', detail: '', players: 15, session: 'spawned', ...patch });
        set({ connection: 'online', detail: '', players: 15, session: 'spawned' });
        expect(connection.status()).toEqual(first);
      }
    });

    it('never hands out a mutable object: a caller cannot corrupt what the other callers read', () => {
      const { connection } = workerConnection();
      const shown = connection.status();
      expect(Object.isFrozen(shown)).toBe(true);
      expect(() => {
        (shown as { players: number }).players = 99;
      }).toThrow(TypeError);
      expect(connection.status().players).toBe(15);
    });

    it('the direct (non-worker) path tracks the session counters and detail', () => {
      const connection = new MpConnection();
      expect(connection.status()).toEqual({ connection: 'closed', detail: '', players: 0, session: '' });
      (connection as unknown as { detail: string }).detail = 'bridge unreachable';
      expect(connection.status().detail).toBe('bridge unreachable');
      (connection as unknown as { state: MpConnectionState }).state = 'connecting';
      expect(connection.status()).toEqual({
        connection: 'connecting',
        detail: 'bridge unreachable',
        players: 0,
        session: '',
      });
    });
  });

  describe('positive cases', () => {
    it('returns the SAME object while nothing changed, in worker and direct mode', () => {
      const { connection } = workerConnection();
      expect(connection.status()).toBe(connection.status());
      const direct = new MpConnection();
      expect(direct.status()).toBe(direct.status());
    });

    it('a field that changes and changes back yields equal content in a new object, then a stable one', () => {
      const { connection, set } = workerConnection();
      const a = connection.status();
      set({ players: 3 });
      const b = connection.status();
      set({ players: 15 });
      const c = connection.status();
      expect(c).toEqual(a);
      expect(c).not.toBe(b);
      expect(connection.status()).toBe(c);
    });

    it('allocates (almost) nothing per call: the fresh-object version cost 56 B per call', () => {
      const { connection } = workerConnection();
      let sink = 0;
      const perCall = bytesPerCall(() => {
        sink += connection.status().players;
      });
      expect(sink).toBeGreaterThan(0);
      expect(perCall).toBeLessThan(8);
    });
  });
});
