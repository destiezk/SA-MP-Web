import type { ScoreboardRow } from '@opensa/game/plugins/mp/scoreboard';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  formatPing,
  SCOREBOARD_MAX_ROWS,
  scoreboardMaxRowsFor,
  ScoreboardPanel,
  visibleRows,
} from './scoreboard-panel';

function many(count: number): ScoreboardRow[] {
  return Array.from({ length: count }, (_, index) => row(index));
}
function row(id: number, overrides: Partial<ScoreboardRow> = {}): ScoreboardRow {
  return { colorCss: '#ff0000', id, isLocal: false, isNpc: false, name: `P${id}`, ping: 40, score: 10, ...overrides };
}

describe('formatPing', () => {
  describe('negative cases', () => {
    it.each([null, 65535, 70000, -1, NaN, Infinity])('shows a dash for the unknown ping %s', (ping) => {
      expect(formatPing(ping)).toBe('-');
    });
  });

  describe('positive cases', () => {
    it('shows the real value, including zero and the highest known ping', () => {
      expect(formatPing(0)).toBe('0');
      expect(formatPing(156)).toBe('156');
      expect(formatPing(65534)).toBe('65534');
    });
  });
});

describe('visibleRows', () => {
  describe('negative cases', () => {
    it('leaves a short list untouched', () => {
      const rows = many(3);
      expect(visibleRows(rows)).toBe(rows);
    });

    it('caps a long list without a local row', () => {
      expect(visibleRows(many(SCOREBOARD_MAX_ROWS + 10))).toHaveLength(SCOREBOARD_MAX_ROWS);
    });

    it('adds nothing when the local row is already within the cap', () => {
      const rows = many(SCOREBOARD_MAX_ROWS + 10);
      rows[3] = row(777, { isLocal: true });
      expect(visibleRows(rows)).toHaveLength(SCOREBOARD_MAX_ROWS);
    });

    it('never swaps the local row into the last slot: the first rows keep their order and rank', () => {
      const rows = many(SCOREBOARD_MAX_ROWS + 10);
      rows[SCOREBOARD_MAX_ROWS + 5] = row(777, { isLocal: true });
      expect(visibleRows(rows).slice(0, SCOREBOARD_MAX_ROWS)).toEqual(rows.slice(0, SCOREBOARD_MAX_ROWS));
    });
  });

  describe('positive cases', () => {
    it('keeps the local player visible when it would be cut', () => {
      const rows = many(SCOREBOARD_MAX_ROWS + 10);
      rows[SCOREBOARD_MAX_ROWS + 5] = row(777, { isLocal: true });
      const shown = visibleRows(rows);
      expect(shown).toHaveLength(SCOREBOARD_MAX_ROWS + 1);
      expect(shown[shown.length - 1].id).toBe(777);
    });

    it('honours a smaller cap', () => {
      expect(visibleRows(many(10), 4)).toHaveLength(4);
    });
  });
});

describe('scoreboardMaxRowsFor', () => {
  describe('negative cases', () => {
    it.each([0, -5, NaN, Infinity])('falls back to the full cap for the unusable height %s', (height) => {
      expect(scoreboardMaxRowsFor(height)).toBe(SCOREBOARD_MAX_ROWS);
    });

    it('never drops below 5 rows nor exceeds the cap', () => {
      expect(scoreboardMaxRowsFor(100)).toBe(5);
      expect(scoreboardMaxRowsFor(5000)).toBe(SCOREBOARD_MAX_ROWS);
    });
  });

  describe('positive cases', () => {
    it('shrinks the list on a short viewport (1024x600 laptop) and fills a 1080p window', () => {
      expect(scoreboardMaxRowsFor(600)).toBe(18);
      expect(scoreboardMaxRowsFor(1080)).toBe(SCOREBOARD_MAX_ROWS);
    });
  });
});

describe('ScoreboardPanel', () => {
  describe('negative cases', () => {
    it('omits the server name text but keeps the player count when the name is unknown', () => {
      const markup = renderToStaticMarkup(createElement(ScoreboardPanel, { entries: [row(1)] }));
      expect(markup).toContain('Players: 1');
      expect(markup).toContain('<span class="sa-scoreboard-title-name"></span>');
    });

    it('shows no gap row when nothing was cut, or when the local row is among the first rows', () => {
      expect(renderToStaticMarkup(createElement(ScoreboardPanel, { entries: many(3) }))).not.toContain(
        'sa-scoreboard-gap',
      );
      const entries = many(30);
      entries[2] = row(777, { isLocal: true });
      const markup = renderToStaticMarkup(createElement(ScoreboardPanel, { entries, maxRows: 10 }));
      expect(markup).not.toContain('sa-scoreboard-gap');
    });

    it('prints no gap row when the cut local row is simply the next rank (rank max+1)', () => {
      const exact = many(11);
      exact[10] = row(777, { isLocal: true });
      const markup = renderToStaticMarkup(createElement(ScoreboardPanel, { entries: exact, maxRows: 10 }));
      expect(markup).not.toContain('sa-scoreboard-gap');
      expect(markup).not.toContain('more players');
      expect(markup).toContain('>777<');
      const withMore = many(12);
      withMore[10] = row(777, { isLocal: true });
      const more = renderToStaticMarkup(createElement(ScoreboardPanel, { entries: withMore, maxRows: 10 }));
      expect(more).not.toContain('sa-scoreboard-gap');
      expect(more).toContain('+1 more players');
    });

    it('never prints 65535 for an unknown ping and dashes missing scores', () => {
      const markup = renderToStaticMarkup(
        createElement(ScoreboardPanel, { entries: [row(2, { ping: 65535, score: null })] }),
      );
      expect(markup).not.toContain('65535');
      expect(markup.match(/>-</g)).toHaveLength(2);
    });
  });

  describe('positive cases', () => {
    it('puts a gap row, then the local row, after the first rows when the local row was cut', () => {
      const entries = many(30);
      entries[27] = row(777, { isLocal: true });
      const markup = renderToStaticMarkup(createElement(ScoreboardPanel, { entries, maxRows: 10, serverName: 'x' }));
      expect(markup).toContain('sa-scoreboard-gap');
      expect(markup.indexOf('sa-scoreboard-gap')).toBeLessThan(markup.indexOf('sa-scoreboard-local'));
      expect(markup).toContain('+19 more players');
      expect(markup).toContain('>P9<');
      expect(markup).not.toContain('>P10<');
    });

    it('renders the server name, player count, columns, player colour and NPC tag', () => {
      const markup = renderToStaticMarkup(
        createElement(ScoreboardPanel, {
          entries: [row(1, { colorCss: '#00ff00', isLocal: true }), row(991, { isNpc: true, name: 'Derek' })],
          serverName: 'Revolution X',
        }),
      );
      expect(markup).toContain('Revolution X');
      expect(markup).toContain('Players: 2');
      for (const header of ['>ID<', '>Name<', '>Score<', '>Ping<']) expect(markup).toContain(header);
      expect(markup).toContain('color:#00ff00');
      expect(markup).toContain('Derek [NPC]');
      expect(markup).toContain('sa-scoreboard-local');
      expect(markup).toContain('>40<');
    });

    it('states how many players are not shown when the list is capped', () => {
      const markup = renderToStaticMarkup(
        createElement(ScoreboardPanel, { entries: many(SCOREBOARD_MAX_ROWS + 4), serverName: 'x' }),
      );
      expect(markup).toContain('+4 more players');
    });
  });
});
