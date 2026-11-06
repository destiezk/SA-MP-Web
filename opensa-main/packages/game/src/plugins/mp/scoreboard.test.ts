import type { BoardEntry, SampSession } from '@samp-web/client/samp-session.js';

import { describe, expect, it } from 'vitest';

import { MpConnection } from './mp-connection';
import { buildScoreboardRows, cssColor } from './scoreboard';

describe('buildScoreboardRows', () => {
  describe('negative cases', () => {
    it('returns an empty list for no entries', () => {
      expect(buildScoreboardRows([], 7)).toStrictEqual([]);
    });

    it('keeps rows with no score data, sorted by id (missing score counts as 0)', () => {
      const rows = buildScoreboardRows(
        [
          { id: 9, isNpc: false, name: 'later' },
          { id: 2, isNpc: false, name: 'early' },
        ],
        null,
      );
      expect(rows.map((row) => row.id)).toStrictEqual([2, 9]);
      expect(rows[0].score).toBeNull();
      expect(rows[0].ping).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('sorts GTA-style: score descending, player id as the tiebreak', () => {
      const entries: BoardEntry[] = [
        { id: 1, isNpc: false, name: 'low', ping: 30, score: 0 },
        { id: 4, isNpc: false, name: 'high', ping: 90, score: 12 },
        { id: 2, isNpc: false, name: 'tie-a', ping: 40, score: 5 },
        { id: 3, isNpc: false, name: 'tie-b', ping: 50, score: 5 },
      ];
      expect(buildScoreboardRows(entries, null).map((row) => row.id)).toStrictEqual([4, 2, 3, 1]);
    });

    it('tints each name with the player colour and flags the local row', () => {
      const entries: BoardEntry[] = [
        { color: 0xff0000ff, id: 3, isNpc: false, name: 'red', ping: 42, score: 2 },
        { id: 7, isNpc: false, name: 'me', ping: 13, score: 1 },
      ];
      const rows = buildScoreboardRows(entries, 7);
      expect(rows[0]).toStrictEqual({
        colorCss: '#ff0000',
        id: 3,
        isLocal: false,
        isNpc: false,
        name: 'red',
        ping: 42,
        score: 2,
      });
      expect(rows[1].isLocal).toBe(true);
      expect(rows[1].colorCss).toBe('#ffffff'); // no colour streamed -> default tint
    });

    it('does not mutate the input entries', () => {
      const entries: BoardEntry[] = [
        { id: 1, isNpc: true, name: 'a' },
        { id: 2, isNpc: false, name: 'b', ping: 1, score: 9 },
      ];
      const snapshot = JSON.stringify(entries);
      buildScoreboardRows(entries, 2);
      expect(JSON.stringify(entries)).toBe(snapshot);
    });
  });
});

describe('cssColor', () => {
  describe('negative cases', () => {
    it('falls back to the default tint for an unknown colour', () => {
      expect(cssColor(undefined)).toBe('#ffffff');
    });
  });

  describe('positive cases', () => {
    it('converts 0xRRGGBBAA to #rrggbb (alpha dropped)', () => {
      expect(cssColor(0x00ff00ff)).toBe('#00ff00');
      expect(cssColor(0x0ab1c200)).toBe('#0ab1c2');
      expect(cssColor(0xff000080)).toBe('#ff0000');
    });
  });
});

describe('scoreboard seam on MpConnection (direct path)', () => {
  /**
   * Duck-typed session slice the seam uses (attachListeners subscribes four
   * buses; playersOf/localPlayerId read the board + our id). Assigning it to
   * the public `session` field mirrors what a finished direct connect does.
   */
  function fakeSession(board: BoardEntry[], selfId: null | number): { fireBoardUpdate(): void; session: SampSession } {
    const unsubscriber = (): void => {};
    const boardUpdateCbs: (() => void)[] = [];
    const session = {
      init: selfId === null ? null : { PlayerID: selfId },
      onBoardUpdate(cb: () => void): () => void {
        boardUpdateCbs.push(cb);

        return unsubscriber;
      },
      onChat: () => unsubscriber,
      onRemoteUpdate: () => unsubscriber,
      onWorldEvent: () => unsubscriber,
      playerBoard: (): BoardEntry[] => board,
      state: 'spawned',
      stop: () => undefined,
    } as unknown as SampSession;

    return { fireBoardUpdate: () => boardUpdateCbs.forEach((cb) => cb()), session };
  }

  describe('negative cases', () => {
    it('returns an empty board and no local id while offline', () => {
      const connection = new MpConnection();
      expect(connection.playersOf()).toStrictEqual([]);
      expect(connection.localPlayerId()).toBeNull();
    });

    it('unsubscribes onPlayers', () => {
      const connection = new MpConnection();
      const { fireBoardUpdate, session } = fakeSession([{ id: 3, isNpc: false, name: 'bob' }], 7);
      connection.session = session;
      const snapshots: BoardEntry[][] = [];
      const off = connection.onPlayers((players) => snapshots.push(players));
      fireBoardUpdate();
      off();
      fireBoardUpdate();
      expect(snapshots.length).toBe(1);
      connection.disconnect();
    });
  });

  describe('positive cases', () => {
    it('playersOf reads the session board and onPlayers pushes fresh snapshots', () => {
      const connection = new MpConnection();
      const board: BoardEntry[] = [
        { id: 3, isNpc: false, name: 'bob', ping: 42, score: 5 },
        { id: 7, isNpc: false, name: 'me', ping: 13, score: 9 },
      ];
      const { fireBoardUpdate, session } = fakeSession(board, 7);
      connection.session = session;

      expect(connection.playersOf()).toBe(board);
      expect(connection.localPlayerId()).toBe(7);

      const snapshots: BoardEntry[][] = [];
      connection.onPlayers((players) => snapshots.push(players));
      fireBoardUpdate();
      expect(snapshots).toStrictEqual([board]);
      connection.disconnect();
    });

    it('feeds buildScoreboardRows into the GTA order end-to-end', () => {
      const connection = new MpConnection();
      connection.session = fakeSession(
        [
          { id: 3, isNpc: false, name: 'bob', ping: 42, score: 5 },
          { id: 7, isNpc: false, name: 'me', ping: 13, score: 9 },
        ],
        7,
      ).session;
      const rows = buildScoreboardRows(connection.playersOf(), connection.localPlayerId());
      expect(rows.map((row) => row.id)).toStrictEqual([7, 3]);
      expect(rows[0].isLocal).toBe(true);
      connection.disconnect();
    });
  });
});
