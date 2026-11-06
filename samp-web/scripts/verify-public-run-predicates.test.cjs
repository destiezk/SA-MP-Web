'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const P = require('./verify-public-run-predicates.cjs');

const series = (dists, t0 = 0, stepMs = 1000, script = true) => dists.map((dist, i) => ({ tMs: t0 + i * stepMs, dist, script }));
const rect = (x, y, width, height) => ({ x, y, width, height });
const fullStats = (over = {}) => ({ orderedHeld: 1, orderedHeldMax: 3, orderedGapMaxMs: 120, duplicatesDropped: 2, windowSlides: 0, windowSlidNumbers: 0, window: 4, windowMax: 9, orderedRescued: 0, orderedOlderDropped: 0, naksSent: 0, ...over });

describe('camera distance flag negative cases', () => {
  it('flags a 3288 m camera that never returns (the RevolutionX sky-only case)', () => {
    const eps = P.cameraFarEpisodes(series([3288, 3288, 3288, 3288, 3288]), { fromMs: 0 });
    assert.equal(eps.length, 1);
    assert.equal(eps[0].durationS, 5, '5 far samples at 1 Hz observed 5 s');
    assert.equal(eps[0].maxDistM, 3288);
    assert.equal(eps[0].scriptSeen, true);
  });
  it('does not flag exactly 2 s of far samples (needs strictly more than 2 s), but 3 consecutive 1 Hz samples are 3 s', () => {
    assert.deepEqual(P.cameraFarEpisodes(series([900, 900, 5]), { fromMs: 0 }), []);
    assert.equal(P.cameraFarEpisodes(series([900, 900, 900, 5]), { fromMs: 0 }).length, 1);
  });
  it('does not treat unknown distances as far, and an unknown ends a run', () => {
    assert.deepEqual(P.cameraFarEpisodes(series([900, null, 900, null, 900, 900]), { fromMs: 0 }), []);
    assert.deepEqual(P.cameraFarEpisodes(series([NaN, undefined, 'x']), { fromMs: 0 }), []);
  });
  it('ignores samples before the spawn timestamp', () => {
    assert.deepEqual(P.cameraFarEpisodes(series([900, 900, 900, 900, 3]), { fromMs: 3500 }), []);
  });
  it('first-spawn verdict fails on a far camera, is unknown without enough samples or spawn time, never a pass', () => {
    const bad = P.firstSpawnWorldVerdict(series(Array(12).fill(3288)), { spawnAtMs: 0, watchS: 12 });
    assert.equal(bad.status, 'fail');
    assert.match(bad.reason, /3288|3288\.0/);
    assert.equal(P.firstSpawnWorldVerdict(series([3, 3]), { spawnAtMs: 0 }).status, 'unknown');
    assert.equal(P.firstSpawnWorldVerdict(series(Array(10).fill(3)), {}).status, 'unknown');
    assert.equal(P.firstSpawnWorldVerdict(series(Array(10).fill(null)), { spawnAtMs: 0 }).status, 'unknown');
  });
  it('is unknown when most of the watch window has no distance (25 nulls and 5 near samples is not a pass)', () => {
    const v = P.firstSpawnWorldVerdict(series([...Array(25).fill(null), 3, 3, 3, 3, 3]), { spawnAtMs: 0, watchS: 30 });
    assert.equal(v.status, 'unknown');
    assert.match(v.reason, /coverage/);
  });
  it('first-spawn verdict fails when a far episode starts late inside the watch window', () => {
    const v = P.firstSpawnWorldVerdict(series([3, 3, 3, 3, 3, 900, 900, 900, 900, 900]), { spawnAtMs: 0, watchS: 10 });
    assert.equal(v.status, 'fail');
  });
  it('distance3 rejects malformed vectors', () => {
    assert.equal(P.distance3(null, [0, 0, 0]), null);
    assert.equal(P.distance3([1, 2], [0, 0, 0]), null);
    assert.equal(P.distance3([NaN, 0, 0], [0, 0, 0]), null);
  });
});

describe('camera distance flag positive cases', () => {
  it('passes a camera that stays behind the player', () => {
    const v = P.firstSpawnWorldVerdict(series([6, 6, 7, 7, 6, 6, 7, 6]), { spawnAtMs: 0, watchS: 8 });
    assert.equal(v.status, 'pass');
  });
  it('flags a run of 3 s above the threshold and records its span', () => {
    const eps = P.cameraFarEpisodes(series([5, 400, 400, 400, 400, 5]), { fromMs: 0, thresholdM: 200 });
    assert.equal(eps.length, 1);
    assert.equal(eps[0].startMs, 1000);
    assert.equal(eps[0].durationS, 4);
  });
  it('describes camera events with type and data', () => {
    assert.match(P.describeCameraEvent({ kind: 'camera', type: 'position', data: { X: 465, Y: -1866.3, Z: 4.4 } }), /^camera:position \{"X":465/);
    assert.equal(P.describeCameraEvent({ kind: 'camera', type: 'behindPlayer' }), 'camera:behindPlayer');
  });
});

describe('scoreboard ping negative cases', () => {
  it('classifies the 65535 sentinel, dashes, zero and absurd values as not real', () => {
    assert.equal(P.classifyPing(65535), 'sentinel');
    assert.equal(P.classifyPing('65535'), 'sentinel');
    assert.equal(P.classifyPing('-'), 'none');
    assert.equal(P.classifyPing(null), 'none');
    assert.equal(P.classifyPing(0), 'zero');
    assert.equal(P.classifyPing(9000), 'implausible');
    assert.equal(P.classifyPing('4294967295'), 'sentinel');
  });
  it('fails when the own row is 65535 in every reading', () => {
    const v = P.pingVerdict([{ hook: 65535, dom: '65535' }, { hook: 65535, dom: '65535' }, { hook: 65535, dom: '65535' }]);
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /65535/);
  });
  // The scoreboard panel prints '-' for an unknown ping (null, 65535, negative, non-finite): the DOM can no longer show the
  // 65535 sentinel, so the sentinel is read from the players() hook (raw numeric ping) when the DOM shows a dash.
  it('fails when the DOM only shows dashes while the hook reports the 65535 sentinel in every reading', () => {
    const v = P.pingVerdict([{ hook: 65535, dom: '-' }, { hook: 65535, dom: '-' }, { hook: 65535, dom: '-' }]);
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /65535 sentinel/);
  });
  it('fails a real ping that regressed to the sentinel when the DOM shows a dash and the hook shows 65535', () => {
    const v = P.pingVerdict([{ hook: 48, dom: '48' }, { hook: 49, dom: '49' }, { hook: 65535, dom: '-' }]);
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /regressed to 65535 after a real value/);
  });
  it('fails a real ping that regressed to unknown (a dash with no hook value) after a real value', () => {
    for (const hook of [null, undefined, '-']) {
      const v = P.pingVerdict([{ hook: 48, dom: '48' }, { hook: 49, dom: '49' }, { hook, dom: '-' }]);
      assert.equal(v.status, 'fail');
      assert.match(v.reason, /regressed to unknown \(-\) after a real value/);
    }
  });
  it('does not infer a sentinel from an unreadable table (dom null) even when the hook shows 65535', () => {
    assert.equal(P.pingVerdict([{ hook: 65535, dom: null }, { hook: 65535, dom: null }]).status, 'unknown');
    const v = P.pingVerdict([{ hook: 48, dom: '48' }, { hook: 49, dom: '49' }, { hook: 65535, dom: null }]);
    assert.notEqual(v.status, 'fail');
  });
  it('is unknown when the table was never readable and fails on dashes only', () => {
    assert.equal(P.pingVerdict([{ hook: null, dom: null }]).status, 'unknown');
    assert.equal(P.pingVerdict([]).status, 'unknown');
    assert.equal(P.pingVerdict([{ hook: null, dom: '-' }, { hook: null, dom: '-' }]).status, 'fail');
  });
  it('is partial, not pass, when the hook never confirms the DOM value (DOM alone is not enough)', () => {
    const v = P.pingVerdict([{ hook: null, dom: '48' }, { hook: null, dom: '51' }, { hook: null, dom: '50' }]);
    assert.equal(v.status, 'partial');
    assert.match(v.reason, /DOM alone/);
  });
  it('is partial when the own row was found by highlight instead of player id, and fails on another name', () => {
    const rows = [{ hook: 48, dom: '48', ownBy: 'highlight', ownName: 'me' }, { hook: 51, dom: '51', ownBy: 'highlight', ownName: 'me' }];
    assert.equal(P.pingVerdict(rows, { nick: 'me' }).status, 'partial');
    assert.equal(P.pingVerdict(rows, { nick: 'someone-else' }).status, 'fail');
  });
  it('fails on a single real reading, a regression to 65535, or DOM and hook disagreeing', () => {
    assert.equal(P.pingVerdict([{ hook: 48, dom: '48' }]).status, 'fail');
    assert.equal(P.pingVerdict([{ hook: 48, dom: '48' }, { hook: 49, dom: '49' }, { hook: 65535, dom: '65535' }]).status, 'fail');
    assert.equal(P.pingVerdict([{ hook: 48, dom: '48' }, { hook: 52, dom: '49' }]).status, 'fail');
  });
});

describe('scoreboard ping positive cases', () => {
  it('treats a dash before the first real value as the normal not-yet-ponged state, even with the hook at 65535', () => {
    const v = P.pingVerdict([{ hook: 65535, dom: '-' }, { hook: null, dom: '-' }, { hook: 48, dom: '48' }, { hook: 51, dom: '51' }]);
    assert.equal(v.status, 'pass');
  });
  it('passes with real values that match the hook', () => {
    const v = P.pingVerdict([{ hook: '-', dom: '-' }, { hook: 48, dom: '48' }, { hook: 51, dom: '51' }]);
    assert.equal(v.status, 'pass');
    assert.deepEqual(v.realValues, [48, 51]);
  });
  it('passes only with the own row found by id and the hook confirming', () => {
    const v = P.pingVerdict([{ hook: 48, dom: '48', ownBy: 'id', ownName: 'me' }, { hook: 51, dom: '51', ownBy: 'id', ownName: 'me' }], { nick: 'me' });
    assert.equal(v.status, 'pass');
  });
  it('parses numeric strings only', () => {
    assert.equal(P.parsePing(' 12 '), 12);
    assert.equal(P.parsePing('12ms'), null);
  });
});

describe('textdraw hit alignment negative cases', () => {
  it('reports the offset defect: a label whose centre is outside every hit box', () => {
    const hits = [{ key: 'g10', rect: rect(100, 50, 60, 20) }];
    const labels = [{ text: 'Next', rect: rect(110, 100, 40, 12) }];
    const a = P.alignTextdraws(hits, labels);
    assert.equal(a.status, 'offset-defect');
    assert.deepEqual(a.offsetLabels, ['Next']);
    assert.equal(a.labels[0].state, 'offset');
    assert.equal(a.labels[0].nearest.key, 'g10');
    assert.ok(a.labels[0].nearest.dy < 0);
  });
  it('is not aligned when there are hits but no labels (the offset test never ran)', () => {
    const a = P.alignTextdraws([{ key: 'g1', rect: rect(0, 0, 20, 20) }], []);
    assert.equal(a.status, 'no-labels');
  });
  it('treats partial overlap without the centre inside as a defect too', () => {
    const a = P.alignTextdraws([{ key: 'g1', rect: rect(0, 0, 20, 20) }], [{ text: 'x', rect: rect(15, 15, 30, 30) }]);
    assert.equal(a.labels[0].state, 'partial-overlap-only');
    assert.equal(a.status, 'offset-defect');
  });
  it('reports no-hits when selection mode drew nothing clickable', () => {
    assert.equal(P.alignTextdraws([], [{ text: 'a', rect: rect(0, 0, 5, 5) }]).status, 'no-hits');
  });
});

describe('textdraw hit alignment positive cases', () => {
  it('is aligned when every label centre sits in a hit, and lists label-less tiles', () => {
    const hits = [{ key: 'g1', rect: rect(0, 0, 50, 20) }, { key: 'g2', rect: rect(200, 200, 40, 60) }];
    const a = P.alignTextdraws(hits, [{ text: 'Close', rect: rect(10, 4, 30, 12) }]);
    assert.equal(a.status, 'aligned');
    assert.deepEqual(a.unlabelledHits, ['g2']);
  });
});

describe('own-label alignment negative cases', () => {
  const hit = (key, text, r) => ({ key, rect: r, info: { text } });
  it('compares only labels that belong to a selectable textdraw: chat lines and watermarks never cause an offset defect', () => {
    const hits = [hit('p60', 'Next', rect(1020, 728, 40, 26)), hit('p63', '', rect(200, 317, 120, 125))];
    const labels = [{ text: 'RXDM - Revolution X Stunt/Race/DM/Freeroam', rect: rect(1108, 767, 217, 29) }, { text: '/rules   /teles   /cmds', rect: rect(478, 780, 485, 18) },
      { text: '', rect: rect(150, 267, 947, 80) }, { text: 'Skins', rect: rect(150, 232, 121, 48) }, { text: 'Next', rect: rect(1014, 732, 51, 18) }];
    const a = P.alignOwnLabels(hits, labels);
    assert.equal(a.status, 'aligned');
    assert.deepEqual(a.offsetLabels, []);
    assert.equal(a.ignoredLabels, 4);
    assert.deepEqual(a.unlabelledHits, ['p63']);
  });
  it('still reports a real offset: the Next label drawn outside its own hit box', () => {
    const a = P.alignOwnLabels([hit('p60', 'Next', rect(1020, 728, 40, 26))], [{ text: 'Next', rect: rect(1020, 600, 40, 18) }, { text: 'other', rect: rect(1020, 728, 40, 26) }]);
    assert.equal(a.status, 'offset-defect');
    assert.deepEqual(a.offsetLabels, ['Next']);
    assert.ok(a.pairs[0].dy > 0);
  });
  it('is never aligned when nothing could be compared (no text hits, or the hit label is not drawn)', () => {
    assert.equal(P.alignOwnLabels([hit('p1', '', rect(0, 0, 10, 10))], [{ text: 'x', rect: rect(0, 0, 10, 10) }]).status, 'no-own-labels');
    assert.equal(P.alignOwnLabels([hit('p1', 'Next', rect(0, 0, 10, 10))], []).status, 'no-own-labels');
    assert.equal(P.alignOwnLabels([], [{ text: 'Next', rect: rect(0, 0, 10, 10) }]).status, 'no-hits');
  });
});

describe('own-label alignment positive cases', () => {
  it('matches labels through colour codes, case and whitespace, choosing the label nearest the hit', () => {
    const a = P.alignOwnLabels([{ key: 'p1', rect: rect(100, 100, 40, 20), info: { text: '~r~Next' } }], [{ text: 'next ', rect: rect(900, 900, 30, 10) }, { text: 'Next', rect: rect(105, 103, 30, 12) }]);
    assert.equal(a.status, 'aligned');
  });
  it('projects the final window of rows for a connection-loss report', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ tSpawnMs: i * 1000, phase: 'sustain', connection: i < 95 ? 'online' : 'closed', session: 'spawned', detail: i < 95 ? '' : 'connection lost', workerMsgsPerS: 10, netIn: { framesPerS: 100, bytesPerS: 5 }, frames: { p50: 16.7 }, heapMB: 500, local: { health: 100 }, extra: 'dropped' }));
    const w = P.finalWindow(rows, 60);
    assert.equal(w.length, 60);
    assert.equal(w[0].tSpawnMs, 40000);
    assert.equal(w[59].detail, 'connection lost');
    assert.equal(w[59].netFramesPerS, 100);
    assert.equal('extra' in w[0], false);
    assert.equal(P.finalWindow([], 60).length, 0);
  });
});

describe('raw textdraw dump negative cases', () => {
  const full = () => ({ key: 'g1', PlayerTextDraw: false, TextDrawID: 1, UseBox: true, Alignment: 1, Proportional: true, LetterSize: { x: 0, y: 5 }, LetterColour: { r: 1, g: 2, b: 3, a: 255 }, TextSize: { x: 550, y: 0 }, BoxColour: { r: 0, g: 0, b: 0, a: 100 }, Shadow: 0, Outline: 0, BackgroundColour: { r: 0, g: 0, b: 0, a: 255 }, Style: 1, Selectable: false, Position: { x: 75, y: 150 }, Model: 0, Rotation: { x: 0, y: 0, z: 0 }, Zoom: 1, Color1: 0, Color2: 0, Text: 'a~n~  b   ' });
  it('returns null for non-objects and lists every documented field that is absent (never invents values)', () => {
    for (const bad of [null, undefined, 'x', 3]) assert.equal(P.normalizeRawTextdraw(bad), null);
    const row = full(); delete row.TextSize; delete row.Zoom; delete row.Rotation; row.Color1 = undefined;
    const n = P.normalizeRawTextdraw(row);
    assert.deepEqual(n.missing.sort(), ['Color1', 'Rotation', 'TextSize', 'Zoom']);
    assert.equal(n.textSize, undefined);
    assert.equal(n.zoom, undefined);
  });
  it('describes non-strings as null and keeps empty text empty', () => {
    assert.equal(P.describeTextEscapes(undefined), null);
    assert.equal(P.describeTextEscapes(5), null);
    const e = P.describeTextEscapes('');
    assert.deepEqual([e.view, e.length, e.newlines, e.trailingSpaces], ['', 0, 0, 0]);
  });
  it('does not turn a single space into a run', () => {
    assert.deepEqual(P.describeTextEscapes('a b c').spaceRuns, []);
  });
});

describe('raw textdraw dump positive cases', () => {
  it('shows ~n~, real newlines, quotes and space-run counts, and counts trailing padding', () => {
    const e = P.describeTextEscapes('Title~n~  indented    gap "q"\nend   ');
    assert.match(e.view, /~n~\{2 sp\}indented\{4 sp\}gap/);
    assert.match(e.view, /\\"q\\"/);
    assert.match(e.view, /\\nend\{3 sp\}$/);
    assert.deepEqual(e.spaceRuns, [2, 4, 3]);
    assert.equal(e.trailingSpaces, 3);
    assert.equal(e.newlines, 2);
  });
  it('normalises a complete RPC 134 row with no missing fields and carries the raw text', () => {
    const row = { key: 'p3', PlayerTextDraw: true, TextDrawID: 3, UseBox: false, Alignment: 4, Proportional: false, LetterSize: { x: 0.5, y: 1.1 }, LetterColour: {}, TextSize: { x: 16, y: 50 }, BoxColour: {}, Shadow: 1, Outline: 2, BackgroundColour: {}, Style: 1, Selectable: true, Position: { x: 125, y: 410 }, Model: 0, Rotation: { x: 0, y: 0, z: 0 }, Zoom: 1, Color1: 0, Color2: 0, Text: 'Close' };
    const n = P.normalizeRawTextdraw(row);
    assert.deepEqual(n.missing, []);
    assert.equal(n.rawText, 'Close');
    assert.deepEqual([n.id, n.playerTextDraw, n.alignment, n.shadow, n.outline, n.selectable], [3, true, 4, 1, 2, true]);
    assert.equal(P.RAW_TEXTDRAW_FIELDS.length, 21);
  });
});

describe('dialog click diagnostics negative cases', () => {
  const snap = (over = {}) => ({ events: { pointerdown: { total: 0, insideDialog: 0, insideButton: 0, whileLocked: 0 }, mousedown: { total: 0, insideDialog: 0, insideButton: 0, whileLocked: 0 }, mouseup: { total: 0, insideDialog: 0, insideButton: 0, whileLocked: 0 }, click: { total: 0, insideDialog: 0, insideButton: 0, whileLocked: 0 } }, buttonHandlerRuns: 0, opens: 1, lockedAtOpen: 1, lockReleases: 0, last: null, ...over });
  const withClick = (c) => { const s = snap(); s.events.click = c; s.events.mouseup = c; s.events.mousedown = c; return s; };
  it('reports missing counters instead of guessing', () => {
    assert.equal(P.diffDialogClicks(snap(), null), null);
    assert.equal(P.diffDialogClicks(snap(), {}), null);
    assert.equal(P.interpretDialogClicks(null).cause, 'counters-missing');
  });
  it('diagnoses a pointer-lock retarget: clicks seen only while locked, none inside the dialog', () => {
    const d = P.diffDialogClicks(snap(), withClick({ total: 1, insideDialog: 0, insideButton: 0, whileLocked: 1 }));
    assert.equal(P.interpretDialogClicks(d, { lockedBefore: 'CANVAS' }).cause, 'retargeted-by-lock');
    assert.equal(P.interpretDialogClicks(d, { lockedBefore: null }).cause, 'retargeted-by-lock');
  });
  it('diagnoses a lost click on the button (inside the button, handler never ran) and no click at all', () => {
    const lost = P.diffDialogClicks(snap(), withClick({ total: 1, insideDialog: 1, insideButton: 1, whileLocked: 0 }));
    assert.equal(P.interpretDialogClicks(lost).cause, 'lost-on-button');
    assert.equal(P.interpretDialogClicks(P.diffDialogClicks(snap(), snap())).cause, 'no-click-seen');
    const elsewhere = P.diffDialogClicks(snap(), withClick({ total: 2, insideDialog: 0, insideButton: 0, whileLocked: 0 }));
    assert.equal(P.interpretDialogClicks(elsewhere).cause, 'clicked-elsewhere');
  });
  it('never reports negative deltas when the counters were reset', () => {
    const d = P.diffDialogClicks(withClick({ total: 9, insideDialog: 9, insideButton: 9, whileLocked: 9 }), snap());
    assert.equal(d.events.click.total, 0);
    assert.equal(d.buttonHandlerRuns, 0);
  });
});

describe('dialog click diagnostics positive cases', () => {
  it('reports the handler running when the button counters moved', () => {
    const before = { events: { click: { total: 3, insideDialog: 1, insideButton: 0, whileLocked: 0 } }, buttonHandlerRuns: 1, opens: 2, lockedAtOpen: 1, lockReleases: 1 };
    const after = { events: { pointerdown: {}, mousedown: {}, mouseup: {}, click: { total: 4, insideDialog: 2, insideButton: 1, whileLocked: 0 } }, buttonHandlerRuns: 2, opens: 2, lockedAtOpen: 1, lockReleases: 1, last: { type: 'click' } };
    const d = P.diffDialogClicks(before, after);
    assert.equal(d.events.click.insideButton, 1);
    assert.equal(d.buttonHandlerRuns, 1);
    assert.equal(P.interpretDialogClicks(d, { lockedBefore: null }).cause, 'handler-ran');
  });
});

describe('placeholder position negative cases', () => {
  it('measures to the local position when the destination is not a preparing spawn placement', () => {
    for (const destination of [null, undefined, { state: 'ready', source: 'spawn', target: [1, 2, 3] }, { state: 'preparing', source: 'spawn', target: null }, { state: 'preparing', source: 'spawn', target: [1] }]) {
      const r = P.cameraReference([0, 0, 0], [3, 4, 0], destination);
      assert.equal(r.placeholder, false);
      assert.equal(r.dist, 5);
      assert.equal(r.source, 'local-position');
    }
  });
  it('counts no placeholder time before the spawn or without a spawn timestamp', () => {
    assert.deepEqual(P.placeholderSummary([{ tMs: 1, placeholder: true }], {}), { spawnSeen: false, placeholderSeconds: 0, longestRunS: 0, firstRunStartS: null, source: null });
    assert.equal(P.placeholderSummary([{ tMs: 100, placeholder: true }, { tMs: 200, placeholder: true }], { spawnAtMs: 1000 }).placeholderSeconds, 0);
  });
  it('item 1b is unknown without a spawn and never changes item 1', () => {
    const list = P.buildChecklist({ spawn: { verdict: { status: 'pass', reason: 'ok' }, respawns: [], farEpisodes: [], cameraEventCount: 1, cameraFlags: [] }, placeholder: { spawnSeen: false, placeholderSeconds: 0 } });
    assert.equal(list.find((i) => i.id === '1b').auto, 'unknown');
    assert.equal(list.find((i) => i.id === '1').auto, 'pass');
  });
});

describe('placeholder position positive cases', () => {
  it('measures the camera to the destination target while the spawn placement is preparing', () => {
    const r = P.cameraReference([100, 0, 0], [-3000, 600, 7], { state: 'preparing', source: 'spawn', target: [103, 4, 0] });
    assert.equal(r.placeholder, true);
    assert.equal(r.dist, 5);
    assert.equal(r.source, 'destination-target');
  });
  it('summarises the placeholder seconds, the longest run and when it started, and reports item 1b as partial with an app finding', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ tMs: 10000 + i * 1000, placeholder: (i >= 1 && i <= 6) || i === 8, destSource: 'spawn' }));
    const s = P.placeholderSummary(rows, { spawnAtMs: 10000 });
    assert.deepEqual([s.placeholderSeconds, s.longestRunS, s.firstRunStartS, s.source], [7, 6, 1, 'spawn']);
    const ev = { spawn: { verdict: { status: 'pass', reason: 'ok' }, respawns: [], farEpisodes: [], cameraEventCount: 1, cameraFlags: [] }, placeholder: s };
    const list = P.buildChecklist(ev);
    assert.equal(list.find((i) => i.id === '1b').auto, 'partial');
    assert.match(list.find((i) => i.id === '1b').detail, /local position placeholder for 7 s after spawn \(over the 5 s allowance\)/);
    assert.equal(list.find((i) => i.id === '1').auto, 'pass', 'the camera pre-check stays independent');
    assert.match(P.collectAppFindings(ev)[0].kind, /local position placeholder for 7 s after spawn/);
  });
  it('item 1b passes when the placeholder lasted 1 s or less', () => {
    const list = P.buildChecklist({ placeholder: { spawnSeen: true, placeholderSeconds: 1, source: 'spawn' } });
    assert.equal(list.find((i) => i.id === '1b').auto, 'pass');
  });
});

describe('item 1b is informational negative cases', () => {
  const b1 = (place) => P.buildChecklist({ placeholder: place }).find((i) => i.id === '1b');
  it('is partial above 5 s of placeholder, or when the destination never became ready even for a short placeholder', () => {
    assert.equal(b1({ spawnSeen: true, placeholderSeconds: 6, source: 'server', destination: { preparingSeconds: 6, firstReadyAtS: 6.5 } }).auto, 'partial');
    const never = b1({ spawnSeen: true, placeholderSeconds: 2, source: 'server', destination: { preparingSeconds: 60, firstReadyAtS: null } });
    assert.equal(never.auto, 'partial');
    assert.match(never.detail, /never became ready/);
  });
  it('is unknown without a spawn, and an app finding is raised only above the 5 s allowance', () => {
    assert.equal(b1({ spawnSeen: false, placeholderSeconds: 0 }).auto, 'unknown');
    assert.deepEqual(P.collectAppFindings({ placeholder: { placeholderSeconds: 5, spawnSeen: true } }), []);
    assert.equal(P.collectAppFindings({ placeholder: { placeholderSeconds: 6, spawnSeen: true } }).length, 1);
  });
});

describe('item 1b is informational positive cases', () => {
  it('passes a 2 s placeholder (Stunt Earth run 2) when the destination became ready, and says so', () => {
    const b = P.buildChecklist({ placeholder: { spawnSeen: true, placeholderSeconds: 2, source: 'server', destination: { preparingSeconds: 3, firstReadyAtS: 3.5 } } }).find((i) => i.id === '1b');
    assert.equal(b.auto, 'pass');
    assert.match(b.detail, /within the 5 s allowance/);
    assert.match(b.detail, /ready at \+3\.5 s/);
  });
  it('passes exactly 5 s', () => {
    assert.equal(P.buildChecklist({ placeholder: { spawnSeen: true, placeholderSeconds: 5, destination: { preparingSeconds: 5, firstReadyAtS: 5.5 } } }).find((i) => i.id === '1b').auto, 'pass');
  });
});

describe('drift taint negative cases', () => {
  const items = [{ id: '1', auto: 'pass', detail: 'ok', title: 't' }, { id: '2', auto: 'fail', detail: 'bad', title: 't' }];
  it('leaves the items untouched without drift (null, undefined or empty)', () => {
    for (const none of [null, undefined, []]) assert.deepEqual(P.markTainted(items, none), items);
  });
  it('lists nothing when the hash maps are equal or missing, and never throws', () => {
    assert.deepEqual(P.driftDetails({ a: '1' }, { a: '1' }), []);
    assert.deepEqual(P.driftDetails(null, undefined), []);
  });
});

describe('drift taint positive cases', () => {
  it('marks every item tainted, prefixes the detail, and does not change the verdicts', () => {
    const drift = P.driftDetails({ 'a.ts': 'h1', 'b.ts': 'h2', 'gone.ts': 'h3' }, { 'a.ts': 'h1x', 'b.ts': 'h2', 'new.ts': 'h4' });
    assert.deepEqual(drift.map((d) => [d.name, d.change]), [['a.ts', 'modified'], ['gone.ts', 'removed'], ['new.ts', 'added']]);
    assert.deepEqual([drift[0].before, drift[0].after], ['h1', 'h1x']);
    const marked = P.markTainted([{ id: '1', auto: 'pass', detail: 'ok', title: 't' }, { id: '2', auto: 'fail', detail: 'bad', title: 't' }], drift);
    assert.deepEqual(marked.map((i) => i.auto), ['pass', 'fail']);
    assert.ok(marked.every((i) => i.tainted === true));
    assert.match(marked[0].detail, /^\[TAINTED BY SOURCE DRIFT: 3 file\(s\) changed during the run, e\.g\. a\.ts, gone\.ts, new\.ts\] ok$/);
  });
});

describe('teardown telemetry negative cases', () => {
  it('does not claim a click when none happened, and names the failure', () => {
    const t = P.classifyDisconnect({ pre: { connection: 'online' }, click: { attempted: true, clicked: false, error: 'Timeout 5000ms exceeded' }, after: { connection: 'online' } });
    assert.deepEqual([t.disconnectClicked, t.disconnectedCleanly], [false, false]);
    assert.match(t.closedBy, /Disconnect click FAILED \(Timeout 5000ms exceeded\).*left online/);
  });
  it('says so when the session closed although the click failed, or no control existed', () => {
    assert.match(P.classifyDisconnect({ pre: { connection: 'online' }, click: { attempted: true, clicked: false, error: 'x' }, after: { connection: 'closed' } }).closedBy, /closed anyway/);
    const none = P.classifyDisconnect({ pre: { connection: 'online' }, click: { attempted: false, clicked: false, reason: 'button not visible' }, after: { connection: 'unknown' } });
    assert.equal(none.disconnectedCleanly, false);
    assert.match(none.closedBy, /no Disconnect control available \(button not visible\)/);
  });
  it('is not clean when the click happened but the session stayed up', () => {
    const t = P.classifyDisconnect({ pre: { connection: 'online' }, click: { attempted: true, clicked: true }, after: { connection: 'online' } });
    assert.deepEqual([t.disconnectClicked, t.disconnectedCleanly], [true, false]);
  });
});

describe('teardown telemetry positive cases', () => {
  it('records a real click that closed the session', () => {
    const t = P.classifyDisconnect({ pre: { connection: 'online' }, click: { attempted: true, clicked: true }, after: { connection: 'closed' } });
    assert.deepEqual([t.disconnectClicked, t.disconnectedCleanly, t.closedBy], [true, true, 'real Disconnect click']);
  });
  it('treats an already closed connection as not needing a click (cleanly = null, with the close reason)', () => {
    const t = P.classifyDisconnect({ pre: { connection: 'closed', detail: 'connection lost (reliable message unacknowledged)' }, click: { attempted: false, clicked: false }, after: null });
    assert.deepEqual([t.disconnectClicked, t.disconnectedCleanly], [false, null]);
    assert.match(t.closedBy, /already closed before teardown \(connection lost/);
  });
});

describe('n/a weapon item negative cases', () => {
  it('does not call it n/a when a weapon was ever granted or when the run history is unknown', () => {
    const taps = [{ code: 'KeyE', weapon: 0 }, { code: 'KeyE', weapon: 0 }];
    assert.equal(P.weaponCycleVerdict(taps, 0, { everNonZero: true }).status, 'unknown');
    assert.equal(P.weaponCycleVerdict(taps, 0).status, 'unknown');
    assert.notEqual(P.weaponCycleVerdict(taps, 22, { everNonZero: false }).status, 'n/a', 'a nonzero start is a weapon');
  });
  it('does not turn a partial read into n/a', () => {
    assert.equal(P.weaponCycleVerdict([{ code: 'KeyE', weapon: 0 }, { code: 'KeyE', weapon: null }], 0, { everNonZero: false }).status, 'partial');
  });
});

describe('n/a weapon item hud/getter agreement negative cases', () => {
  const taps = [{ code: 'KeyE', weapon: 0 }, { code: 'KeyE', weapon: 0 }];
  it('FAILS (not n/a) when the getter reads 0 but the HUD icon shows a weapon (a regressed getter on a server that grants weapons)', () => {
    const v = P.weaponCycleVerdict(taps, 0, { everNonZero: false, hudNames: ['PISTOL', 'PISTOL'], grantEventSeen: false });
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /getter and HUD disagree/);
    assert.match(v.reason, /PISTOL/);
  });
  it('FAILS when a weapon grant event was seen but the armed id never left 0', () => {
    assert.equal(P.weaponCycleVerdict(taps, 0, { everNonZero: false, hudNames: ['Unarmed'], grantEventSeen: true }).status, 'fail');
  });
  it('is not n/a without HUD corroboration (no HUD reading at all) or without the grant-event knowledge', () => {
    assert.notEqual(P.weaponCycleVerdict(taps, 0, { everNonZero: false, hudNames: [null, null], grantEventSeen: false }).status, 'n/a');
    assert.notEqual(P.weaponCycleVerdict(taps, 0, { everNonZero: false, hudNames: ['Unarmed'] }).status, 'n/a');
    assert.notEqual(P.weaponCycleVerdict(taps, 0, { everNonZero: false, hudNames: ['Unarmed'], grantEventSeen: undefined }).status, 'n/a');
  });
});

describe('n/a weapon item positive cases', () => {
  it('is n/a when the armed id stayed 0 for the whole run, the HUD showed no weapon and no grant event was seen, and the checklist item is n/a (not unknown)', () => {
    const v = P.weaponCycleVerdict([{ code: 'KeyE', weapon: 0 }, { code: 'KeyE', weapon: 0 }], 0, { everNonZero: false, hudNames: ['Unarmed', 'Unarmed', null], grantEventSeen: false });
    assert.equal(v.status, 'n/a');
    assert.match(v.reason, /no weapon granted.*HUD icon showed Unarmed.*no weapon grant event/);
    const item = P.buildChecklist({ weapons: { ran: true, verdict: v, reverse: v } }).find((i) => i.id === '4');
    assert.equal(item.auto, 'n/a');
  });
});

/** Synthetic RGBA image: fill(x, y) -> [r, g, b]. */
function image(width, height, fill) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const [r, g, b] = fill(x, y); const i = (y * width + x) * 4; data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255; }
  return { width, height, data };
}
const checker = (x, y) => (((x >> 2) + (y >> 2)) % 2 === 0 ? [200, 180, 90] : [40, 60, 30]);

describe('pixel classifier negative cases', () => {
  it('returns null for missing, malformed or too small images', () => {
    assert.equal(P.classifyImage(null), null);
    assert.equal(P.classifyImage({ width: 10, height: 10, data: new Uint8Array(4) }), null);
    assert.equal(P.classifyImage({ width: 'x', height: 10, data: new Uint8Array(400) }), null);
    assert.equal(P.classifyImage(image(20, 20, () => [0, 0, 0])), null, 'no complete 16x16 block fits the crop');
  });
  it('calls a flat sky, a smooth sky gradient and an all-black frame empty (sky-only or black-only), never a world', () => {
    for (const fill of [() => [135, 206, 235], (x, y) => [100 + (y >> 3), 160 + (y >> 4), 220], () => [0, 0, 0], () => [10, 8, 12]]) {
      const c = P.classifyImage(image(640, 400, fill));
      assert.equal(c.classification, 'empty');
      assert.ok(c.textured < 0.02);
    }
  });
  it('ignores texture outside the crop', () => {
    const c = P.classifyImage(image(640, 400, (x, y) => (x < 100 || y > 380 ? checker(x, y) : [135, 206, 235])));
    assert.equal(c.classification, 'empty');
  });
  it('a mid amount of detail (overlay text over a void) is uncertain, never world', () => {
    const c = P.classifyImage(image(640, 400, (x, y) => (x < 330 && x >= 150 && y > 60 && y < 180 ? checker(x, y) : [0, 0, 0])));
    assert.equal(c.classification, 'uncertain');
  });
});

describe('pixel classifier positive cases', () => {
  it('calls a fully textured scene a world and reports the block shares', () => {
    const c = P.classifyImage(image(640, 400, checker));
    assert.equal(c.classification, 'world');
    assert.ok(c.textured > 0.9);
    assert.ok(c.blocks > 100);
  });
  it('a textured lower half with sky above is still a world; a custom crop and thresholds are honoured', () => {
    const img = image(640, 400, (x, y) => (y > 160 ? checker(x, y) : [135, 206, 235]));
    assert.equal(P.classifyImage(img).classification, 'world');
    assert.equal(P.classifyImage(img, { crop: [0, 1, 0, 0.3] }).classification, 'empty');
    assert.equal(P.classifyImage(img, { worldMin: 0.99 }).classification, 'uncertain');
  });
  // The calibration needs the archived screenshots and pngjs. Without them it is reported as SKIPPED with the missing path in the title;
  // PUBLIC_RUN_REQUIRE_ARCHIVE=1 turns a missing input into a failure (like the weapon drift tests with SA_REQUIRE_GAME_DATA).
  const fsCal = require('node:fs'), pathCal = require('node:path');
  const docsCal = pathCal.resolve(__dirname, '../docs');
  const pngjsPath = pathCal.resolve(__dirname, '../../opensa-main/node_modules/pngjs');
  const expectedCal = [['public-run-stuntearth-2026-10-23/run1/02-spawn+1.5s.png', 'empty'], ['public-run-stuntearth-2026-10-23/run2/02-spawn+1.5s.png', 'world'], ['public-run-stuntearth-2026-10-23/run2/03-spawn+10s.png', 'world'], ['public-run-stuntearth-2026-10-23/run2/04-spawn+end.png', 'world'], ['public-run-revx-2026-10-23/run5/03-spawn+10s.png', 'world'], ['public-play-session-2026-10-23/04-help-closed.png', 'empty']];
  const missingCal = [...(fsCal.existsSync(pngjsPath) ? [] : ['opensa-main/node_modules/pngjs']), ...expectedCal.map(([rel]) => rel).filter((rel) => !fsCal.existsSync(pathCal.join(docsCal, rel)))];
  const strictCal = process.env.PUBLIC_RUN_REQUIRE_ARCHIVE === '1';
  it('matches the archived runs: Stunt Earth run 1 (starry sky) empty, run 2 and RevolutionX run 5 settled frames world' + (missingCal.length ? ' (SKIPPED: ' + missingCal[0] + ' missing' + (missingCal.length > 1 ? ' +' + (missingCal.length - 1) + ' more' : '') + ')' : ''), (t) => {
    if (missingCal.length) {
      if (strictCal) assert.fail('PUBLIC_RUN_REQUIRE_ARCHIVE=1 but missing: ' + missingCal.join(', '));
      t.skip('SKIPPED: ' + missingCal.join(', ') + ' missing');
      return;
    }
    const { PNG } = require(pngjsPath);
    for (const [rel, want] of expectedCal) { const p = PNG.sync.read(fsCal.readFileSync(pathCal.join(docsCal, rel))); assert.equal(P.classifyImage({ width: p.width, height: p.height, data: p.data }).classification, want, rel); }
  });
  it('documents that RevolutionX +1.5 s frames classify uncertain, so item 1 there can only reach partial from pixels (asserted on the archive when present)', (t) => {
    const rel = 'public-run-revx-2026-10-23/run5/02-spawn+1.5s.png';
    if (missingCal.length || !fsCal.existsSync(pathCal.join(docsCal, rel))) { if (strictCal) assert.fail('PUBLIC_RUN_REQUIRE_ARCHIVE=1 but missing: ' + rel); t.skip('SKIPPED: ' + rel + ' missing'); return; }
    const { PNG } = require(pngjsPath);
    const p = PNG.sync.read(fsCal.readFileSync(pathCal.join(docsCal, rel)));
    const c = P.classifyImage({ width: p.width, height: p.height, data: p.data });
    assert.equal(c.classification, 'uncertain');
    assert.equal(P.spawnPixelsVerdict([{ name: '02-spawn+1.5s', ...c }, { name: '03-spawn+10s', classification: 'world', textured: 0.57 }, { name: '04-spawn+end', classification: 'world', textured: 0.57 }]).status, 'partial');
  });
});

describe('spawn pixels verdict negative cases', () => {
  const shot = (name, classification, textured = 0.5) => ({ name, classification, textured });
  const EARLY = '02-spawn+1.5s', LATE = '03-spawn+10s', END = '04-spawn+end';
  it('is unknown without any decodable screenshot, or with only the early one (nothing settled to judge)', () => {
    assert.equal(P.spawnPixelsVerdict([]).status, 'unknown');
    assert.equal(P.spawnPixelsVerdict([{ name: EARLY, classification: null }]).status, 'unknown');
    assert.equal(P.spawnPixelsVerdict([shot(EARLY, 'world')]).status, 'unknown');
  });
  it('fails when a settled screenshot (+10 s or the last) is empty', () => {
    assert.equal(P.spawnPixelsVerdict([shot(EARLY, 'world'), shot(LATE, 'empty', 0.01), shot(END, 'world')]).status, 'fail');
    assert.equal(P.spawnPixelsVerdict([shot(EARLY, 'world'), shot(LATE, 'world'), shot(END, 'empty', 0.01)]).status, 'fail');
    assert.equal(P.spawnPixelsVerdict([shot(LATE, 'empty', 0)]).status, 'fail');
  });
  it('selects the settled shots by NAME: a missing +1.5 s shot does not turn the +10 s shot into the early one', () => {
    assert.equal(P.spawnPixelsVerdict([shot(LATE, 'empty', 0.01), shot(END, 'world')]).status, 'fail', 'an empty +10 s shot must fail even without the +1.5 s shot');
    assert.equal(P.spawnPixelsVerdict([{ name: EARLY, classification: null }, shot(LATE, 'empty', 0.01), shot(END, 'world')]).status, 'fail');
    const missingEarly = P.spawnPixelsVerdict([shot(LATE, 'world'), shot(END, 'world')]);
    assert.equal(missingEarly.status, 'partial', 'pass needs every shot including the early one');
    assert.match(missingEarly.reason, /\+1\.5 s shot is missing or undecodable/);
  });
  it('is partial, not pass, for uncertain frames or a world that appeared late (the RevolutionX +1.5 s case)', () => {
    assert.equal(P.spawnPixelsVerdict([shot(EARLY, 'world'), shot(LATE, 'uncertain', 0.2), shot(END, 'world')]).status, 'partial');
    assert.equal(P.spawnPixelsVerdict([shot(EARLY, 'empty', 0.01), shot(LATE, 'world'), shot(END, 'world')]).status, 'partial');
    const revx = P.spawnPixelsVerdict([shot(EARLY, 'uncertain', 0.236), shot(LATE, 'world', 0.573), shot(END, 'world', 0.573)]);
    assert.equal(revx.status, 'partial');
    assert.match(revx.reason, /human look/);
  });
});

describe('spawn pixels verdict positive cases', () => {
  it('passes when every spawn screenshot shows a world, and names the numbers', () => {
    const v = P.spawnPixelsVerdict([{ name: '02-spawn+1.5s', classification: 'world', textured: 0.54 }, { name: '03-spawn+10s', classification: 'world', textured: 0.36 }, { name: '04-spawn+end', classification: 'world', textured: 0.36 }]);
    assert.equal(v.status, 'pass');
    assert.match(v.reason, /02-spawn\+1\.5s world \(0\.54\)/);
  });
  it('item 1 passes by pixels while the camera is server-scripted far away (camera distance alone never fails it)', () => {
    const ev = { spawn: { verdict: { status: 'unknown', reason: 'only 0 camera-distance samples' }, pixels: { verdict: { status: 'pass', reason: 'world visible' } }, respawns: [], farEpisodes: [], cameraEventCount: 4, cameraFlags: [] } };
    assert.equal(P.buildChecklist(ev).find((i) => i.id === '1').auto, 'pass');
  });
});

describe('item 1 by pixels negative cases', () => {
  const item = (list, id) => list.find((i) => i.id === id);
  it('fails on an empty settled frame even when the camera verdict passed', () => {
    const ev = { spawn: { verdict: { status: 'pass', reason: 'near' }, pixels: { verdict: { status: 'fail', reason: 'empty' } }, respawns: [], farEpisodes: [], cameraEventCount: 1, cameraFlags: [] } };
    assert.equal(item(P.buildChecklist(ev), '1').auto, 'fail');
  });
  it('fails when the pixels pass but the NON-scripted follow camera was far from the player', () => {
    const ev = { spawn: { verdict: { status: 'fail', reason: 'far' }, pixels: { verdict: { status: 'pass', reason: 'world' } }, respawns: [], farEpisodes: [], cameraEventCount: 1, cameraFlags: [] } };
    assert.equal(item(P.buildChecklist(ev), '1').auto, 'fail');
  });
  it('is partial for a later non-scripted far episode, and falls back to the camera verdict when the pixels are unknown', () => {
    const later = { spawn: { verdict: { status: 'pass', reason: 'ok' }, pixels: { verdict: { status: 'pass', reason: 'world' } }, respawns: [], farEpisodes: [{ startMs: 5, durationS: 5, maxDistM: 900 }], cameraEventCount: 1, cameraFlags: [] } };
    assert.equal(item(P.buildChecklist(later), '1').auto, 'partial');
    const unknownPx = { spawn: { verdict: { status: 'fail', reason: 'far' }, pixels: { verdict: { status: 'unknown', reason: 'no png' } }, respawns: [], farEpisodes: [], cameraEventCount: 1, cameraFlags: [] } };
    assert.equal(item(P.buildChecklist(unknownPx), '1').auto, 'fail');
  });
});

describe('camera pitch negative cases', () => {
  it('returns null for bad input and a zero offset', () => {
    for (const [a, b] of [[null, [0, 0, 0]], [[0, 0, 1], undefined], [[0, 0], [0, 0, 0]], [[NaN, 0, 1], [0, 0, 0]], [[1, 2, 3], [1, 2, 3]]]) assert.equal(P.cameraPitchDeg(a, b), null);
  });
  it('plans nothing when the pitch is unknown, and flips the sign when the last move made it worse', () => {
    assert.deepEqual(P.nextPitchMove({ pitch: null, target: 32 }), { done: true, reason: 'pitch unknown' });
    assert.equal(P.nextPitchMove({ pitch: 78, target: 32, last: { dy: 40, errorBefore: 40 } }).dy, -40, 'error grew from 40 to 46: flip');
  });
  it('never asks to move when already within the tolerance', () => {
    assert.equal(P.nextPitchMove({ pitch: 36, target: 32 }).done, true);
    assert.equal(P.nextPitchMove({ pitch: 24, target: 32 }).done, true);
  });
});

describe('camera pitch positive cases', () => {
  it('computes the elevation angle: 0, 45 and 90 degrees (top-down)', () => {
    assert.equal(Math.round(P.cameraPitchDeg([10, 0, 0], [0, 0, 0])), 0);
    assert.equal(Math.round(P.cameraPitchDeg([0, 5, 5], [0, 0, 0])), 45);
    assert.equal(Math.round(P.cameraPitchDeg([0, 0, 9], [0, 0, 0])), 90);
  });
  it('uses a default sign first, keeps it while the error shrinks, and clamps to the step size', () => {
    assert.deepEqual(P.nextPitchMove({ pitch: 78, target: 32 }), { done: false, dy: 40, error: 46 });
    assert.equal(P.nextPitchMove({ pitch: 60, target: 32, last: { dy: -40, errorBefore: 46 } }).dy, -40);
    assert.equal(P.nextPitchMove({ pitch: 60, target: 32, step: 15 }).dy, 15);
  });
});

describe('pointer release plan negative cases', () => {
  it('does nothing when the pointer is not locked', () => {
    assert.equal(P.planPointerRelease({ lockedTag: null, dialogOpen: false, chatFocused: false, triedExit: false }).action, 'none');
  });
  it('never presses Escape while a dialog is open or the chat is focused', () => {
    assert.equal(P.planPointerRelease({ lockedTag: 'CANVAS', dialogOpen: true, chatFocused: false, triedExit: true }).action, 'skip');
    assert.equal(P.planPointerRelease({ lockedTag: 'CANVAS', dialogOpen: false, chatFocused: true, triedExit: true }).action, 'skip');
  });
  it('tries exitPointerLock before ever pressing Escape', () => {
    assert.equal(P.planPointerRelease({ lockedTag: 'CANVAS', dialogOpen: false, chatFocused: false, triedExit: false }).action, 'exit');
    assert.equal(P.planPointerRelease({ lockedTag: 'CANVAS', dialogOpen: true, chatFocused: true, triedExit: false }).action, 'exit');
  });
});

describe('pointer release plan selection and menu negative cases', () => {
  it('never presses Escape during textdraw selection mode or with a menu visible', () => {
    const base = { lockedTag: 'CANVAS', dialogOpen: false, chatFocused: false, triedExit: true };
    const sel = P.planPointerRelease({ ...base, selecting: true });
    assert.equal(sel.action, 'skip');
    assert.match(sel.reason, /selection mode/);
    const menu = P.planPointerRelease({ ...base, menuOpen: true });
    assert.equal(menu.action, 'skip');
    assert.match(menu.reason, /menu is visible/);
  });
});

describe('pointer release plan positive cases', () => {
  it('presses Escape once only after exitPointerLock failed and nothing is open', () => {
    assert.equal(P.planPointerRelease({ lockedTag: 'CANVAS', dialogOpen: false, chatFocused: false, triedExit: true }).action, 'escape');
  });
});

describe('leaf row safety screen negative cases', () => {
  it('skips destructive, privileged and priced rows (case-insensitive), and reports allRisky when nothing safe is left', () => {
    const rows = ['Back', 'DELETE my stats', '{FF0000}Reset account', 'Admin panel', 'Ban list', 'Kick player', 'Clear weapons', 'Buy VIP', 'Purchase skin', 'Logout', 'Quit game', 'Change password', 'Register', 'Save stats', 'Skin pack $5', 'Boost 100 coins', 'Price list', '5$ gift'];
    const r = P.pickLeafRowChecked(rows);
    assert.equal(r.index, null);
    assert.equal(r.allRisky, true);
    assert.ok(r.skipped.length >= 15);
    assert.equal(P.pickLeafRow(rows), null);
  });
  it('is not allRisky when there is simply nothing but navigation', () => {
    const r = P.pickLeafRowChecked(['Back', 'Close']);
    assert.deepEqual([r.index, r.allRisky], [null, false]);
  });
  it('rejects --teles-command values outside ^/[a-z]{1,12}$ (single-letter commands allowed since the UIF /t run)', () => {
    const { parseArgs, buildConfig } = require('./verify-public-run-browser.cjs');
    const base = ['--host', '185.239.239.92', '--port', '7777', '--bridge', 'ws://127.0.0.1:8766'];
    for (const bad of ['/teles now', '/Teles', '/tele5', '/' + 'a'.repeat(13), '/tele\n', '/te-les', 'teles', '/', ' /teles']) {
      assert.throws(() => buildConfig(parseArgs([...base, '--teles-command', bad]), {}), /--teles-command/, JSON.stringify(bad));
    }
    assert.equal(buildConfig(parseArgs([...base, '--teles-command', '/t']), {}).telesCommand, '/t');
  });
});

describe('leaf row safety screen positive cases', () => {
  it('picks the first safe row and lists what it skipped; accepts a plain lowercase command', () => {
    const r = P.pickLeafRowChecked(['Back', 'Admin Loaded Stunts', 'Buy VIP', 'Stunt Park 1', 'Stunt Park 2']);
    assert.equal(r.index, 3);
    assert.deepEqual(r.skipped.map((x) => x.index), [1, 2]);
    assert.equal(r.allRisky, false);
    const { parseArgs, buildConfig } = require('./verify-public-run-browser.cjs');
    const c = buildConfig(parseArgs(['--host', '185.239.239.92', '--port', '7777', '--bridge', 'ws://127.0.0.1:8766', '--teles-command', '/tp']), {});
    assert.equal(c.telesCommand, '/tp');
  });
  it('3b names a stopped leaf walk and does not count it as a failed level', () => {
    const te = { ran: true, levels: [{ level: 1, shown: true, ok: true }], moved: false, movedMetres: 0, healthAfter: 100, leafWalkStopped: { level: 2, reason: 'every non-navigation row is destructive, privileged or priced', skipped: [{ text: 'Buy VIP' }] } };
    const t = P.buildChecklist({ teles: te }).find((i) => i.id === '3b');
    assert.notEqual(t.auto, 'fail');
    assert.match(t.detail, /walk stopped at level 2/);
  });
});

describe('leaf row negative cases', () => {
  it('returns null when every row is navigation, empty or not a string', () => {
    assert.equal(P.pickLeafRow(['Back', '<< Main menu', 'Close', '{FF0000}Cancel', 'Next page', '..']), null);
    assert.equal(P.pickLeafRow([]), null);
    assert.equal(P.pickLeafRow(undefined), null);
    assert.equal(P.pickLeafRow(['', '   ', null, 5]), null);
  });
});

describe('leaf row positive cases', () => {
  it('picks the first non-navigation row, through colour codes, and does not mistake Backstreet for Back', () => {
    assert.equal(P.pickLeafRow(['Back', '{83BFBF}Close', 'Loop 1', 'Loop 2']), 2);
    assert.equal(P.pickLeafRow(['Backstreet Ramp', 'Close']), 0);
    assert.equal(P.pickLeafRow(['{FF9900}Stunt Park']), 0);
  });
});

describe('sprite buttons negative cases', () => {
  const hit = (key, text, style, r) => ({ key, rect: r, info: { text, style } });
  it('does not treat a style-4 textdraw without a txd:texture name, or a text textdraw, as a sprite', () => {
    assert.equal(P.isSpriteHit(hit('p1', 'Next', 4, rect(0, 0, 10, 10))), false);
    assert.equal(P.isSpriteHit(hit('p1', 'ld_pool:ball', 1, rect(0, 0, 10, 10))), false);
    assert.equal(P.isSpriteHit(hit('p1', 'a:b:c', 4, rect(0, 0, 10, 10))), false);
    assert.equal(P.isSpriteHit(null), false);
  });
  it('still compares ordinary text buttons next to sprites and reports their offset', () => {
    const a = P.alignOwnLabels([hit('p1', 'ld_pool:base', 4, rect(0, 0, 40, 20)), hit('p2', 'Close', 1, rect(100, 100, 40, 20))], [{ text: 'Close', rect: rect(100, 300, 40, 18) }]);
    assert.equal(a.status, 'offset-defect');
    assert.deepEqual(a.skippedSprites, ['p1']);
  });
  it('item 3a is partial when the only click (a sprite) did nothing', () => {
    const ev = { skins: { ran: true, selectionBegan: true, alignment: { status: 'sprites-only', offsetLabels: [], skippedSprites: ['p60'] }, clicks: [{ target: 'sprite quad centre', via: 'rightmost', label: null, pageChanged: false }, { target: 'tile', selectionEnded: true }] } };
    assert.notEqual(P.buildChecklist(ev).find((i) => i.id === '3a').auto, 'pass');
    assert.match(P.buildChecklist(ev).find((i) => i.id === '3a').detail, /rightmost-sprite guess/);
  });
});

describe('sprite buttons positive cases', () => {
  const hit = (key, text, style, r) => ({ key, rect: r, info: { text, style } });
  it('skips sprites for the label-vs-hit alignment and says so (sprites-only, not no-own-labels)', () => {
    const a = P.alignOwnLabels([hit('p1', 'ld_pool:base', 4, rect(0, 0, 40, 20)), hit('p2', 'ld_pool:ball', 4, rect(60, 0, 40, 20)), hit('p3', '', 5, rect(0, 40, 60, 70))], []);
    assert.equal(a.status, 'sprites-only');
    assert.deepEqual(a.skippedSprites, ['p1', 'p2']);
    assert.deepEqual(a.unlabelledHits, ['p1', 'p2', 'p3']);
  });
  it('item 3a passes with sprite buttons when the sprite click changed the page and a tile click worked, noting the skipped alignment', () => {
    const ev = { skins: { ran: true, selectionBegan: true, alignment: { status: 'sprites-only', offsetLabels: [], skippedSprites: ['p60', 'p61'] }, clicks: [{ target: 'sprite quad centre', via: 'label-over-sprite', label: 'next', pageChanged: true }, { target: 'tile', selectionEnded: true }] } };
    const a = P.buildChecklist(ev).find((i) => i.id === '3a');
    assert.equal(a.auto, 'pass');
    assert.match(a.detail, /label alignment skipped for 2 sprite button/);
    assert.match(a.detail, /sprite button click changed the page/);
    assert.match(a.detail, /label "next" over it/);
  });
});

describe('sprite button picking (Stunt Earth /skins layout, 2026-11-01)', () => {
  const hit = (key, text, style, r, selectable = true) => ({ key, rect: r, info: { text, style, selectable } });
  const raw = (key, text, style, selectable, pos, size) => ({ key, rawText: text, text: { view: text }, style, selectable, position: pos, textSize: size });
  const NEXT = /^\s*(next|>>|>)\s*$/i;
  // scaled rects/positions from the real run: LD_POOL:ball scrollbar knobs rightmost at x=906,
  // the Back/Next tvbase quads at the bottom with non-selectable 'Back'/'Next' labels over them
  const hits = [
    hit('p27', 'LD_POOL:ball', 4, rect(906, 237.5, 14, 16.1)),
    hit('p29', 'LD_POOL:ball', 4, rect(906, 523.2, 14, 16.1)),
    hit('p35', 'ld_plan:tvbase', 4, rect(508, 551.8, 92, 23.2)),
    hit('p42', 'ld_plan:tvbase', 4, rect(648, 551.8, 92, 23.2)),
  ];
  const draws = [
    raw('p27', 'LD_POOL:ball', 4, true, { x: 453, y: 133 }, { x: 7, y: 9 }),
    raw('p29', 'LD_POOL:ball', 4, true, { x: 453, y: 293 }, { x: 7, y: 9 }),
    raw('p35', 'ld_plan:tvbase', 4, true, { x: 254, y: 309 }, { x: 46, y: 13 }),
    raw('p42', 'ld_plan:tvbase', 4, true, { x: 324, y: 309 }, { x: 46, y: 13 }),
    raw('p36', 'Back', 1, false, { x: 278, y: 311 }, { x: 1280, y: 1280 }),
    raw('p43', 'Next', 1, false, { x: 348, y: 311 }, { x: 1280, y: 1280 }),
  ];
  it('picks the tvbase quad the Next label sits over, never the rightmost scrollbar knob', () => {
    const pick = P.pickSpriteButton(hits, draws, NEXT);
    assert.equal(pick.hit.key, 'p42');
    assert.equal(pick.via, 'label-over-sprite');
    assert.equal(pick.label, 'next');
    // the click point is the sprite quad's own rectangle centre, never the label geometry
    const cx = pick.hit.rect.x + pick.hit.rect.width / 2, cy = pick.hit.rect.y + pick.hit.rect.height / 2;
    assert.equal(cx, 694);
    assert.ok(Math.abs(cy - 563.4) < 0.01);
  });
  it('prefers the selectable sprite over a separate visible Next label in the DOM', () => {
    const label = { text: 'Next', rect: rect(680, 550, 28, 14) };
    const spritePick = P.pickSpriteButton(hits, draws, NEXT);
    const target = P.selectNextTextdraw([label], spritePick, NEXT);
    assert.equal(target.kind, 'sprite');
    assert.equal(target.pick.hit.key, 'p42');
    assert.equal(P.selectNextTextdraw([label], { hit: hits[0], via: 'rightmost' }, NEXT).kind, 'label');
    assert.equal(P.selectNextTextdraw([], spritePick, NEXT).kind, 'sprite');
    assert.equal(P.selectNextTextdraw([], null, NEXT), null);
  });
  it('colour codes in the overlying label do not break the match', () => {
    const coded = draws.map((d) => (d.key === 'p43' ? raw('p43', '~y~>>~w~', 1, false, { x: 348, y: 311 }, { x: 1280, y: 1280 }) : d));
    assert.equal(P.pickSpriteButton(hits, coded, NEXT).hit.key, 'p42');
  });
  it('falls back to the rightmost sprite, labelled as a guess, when no label sits over any sprite', () => {
    const bare = [hits[0], hits[1]];
    const pick = P.pickSpriteButton(bare, draws, NEXT);
    assert.equal(pick.hit.key, 'p27');
    assert.equal(pick.via, 'rightmost');
    assert.equal(pick.label, null);
  });
  it('clicks a selectable own-label hit when the Next label owns a hit box of its own', () => {
    const withOwnLabel = [hit('p1', 'ld_plan:tvbase', 4, rect(0, 0, 40, 20)), hit('p2', '~r~Next', 1, rect(100, 100, 40, 20))];
    const pick = P.pickSpriteButton(withOwnLabel, [], NEXT);
    assert.equal(pick.hit.key, 'p2');
    assert.equal(pick.via, 'own-label-hit');
    assert.equal(pick.label, 'next');
  });
  it('returns null without sprite hits and tolerates missing/malformed raw draws', () => {
    assert.equal(P.pickSpriteButton([], draws, NEXT), null);
    assert.equal(P.pickSpriteButton(null, undefined, NEXT), null);
    const pick = P.pickSpriteButton([hit('p1', 'LD_POOL:ball', 4, rect(0, 0, 10, 10))], [raw('p1', 'LD_POOL:ball', 4, true, null, null)], NEXT);
    assert.equal(pick.via, 'rightmost');
    assert.equal(P.pickSpriteButton([hit('p1', 'LD_POOL:ball', 4, rect(0, 0, 10, 10))], [], NEXT).via, 'rightmost');
  });
});

describe('destination timing negative cases', () => {
  it('has no numbers without a spawn timestamp, and ignores rows outside the arrival window', () => {
    assert.deepEqual(P.destinationTiming([{ tMs: 1, state: 'preparing' }], {}), { preparingSeconds: null, firstReadyAtS: null, samples: 0 });
    const t = P.destinationTiming([{ tMs: 100000, state: 'preparing' }, { tMs: 100500, state: 'ready' }], { spawnAtMs: 1000 });
    assert.deepEqual([t.preparingSeconds, t.firstReadyAtS, t.samples], [0, null, 0]);
  });
  it('a later teleport preparing a destination is not counted as the spawn placeholder', () => {
    const rows = [{ tMs: 1000, placeholder: true }, { tMs: 2000, placeholder: true }, { tMs: 200000, placeholder: true }, { tMs: 201000, placeholder: true }];
    assert.equal(P.placeholderSummary(rows, { spawnAtMs: 1000 }).placeholderSeconds, 2);
  });
  it('treats a server-sourced preparing destination as a placeholder reference (Stunt Earth target [0,0,5])', () => {
    const r = P.cameraReference([1832, -2387, 16], [0, 0, 5], { state: 'preparing', source: 'server', target: [1830, -2385, 16] });
    assert.equal(r.placeholder, true);
    assert.ok(r.dist < 4);
  });
});

describe('destination timing positive cases', () => {
  it('counts the preparing seconds and when the placement first read ready', () => {
    const rows = [0, 1, 2, 3, 4].map((i) => ({ tMs: 10000 + i * 1000, state: i < 3 ? 'preparing' : 'ready' }));
    const t = P.destinationTiming(rows, { spawnAtMs: 10000 });
    assert.deepEqual([t.preparingSeconds, t.firstReadyAtS, t.samples], [3, 3, 5]);
  });
  it('shows the destination timing in item 1b', () => {
    const b = P.buildChecklist({ placeholder: { spawnSeen: true, placeholderSeconds: 0, source: null, destination: { preparingSeconds: 3, firstReadyAtS: 3.5 } } }).find((i) => i.id === '1b');
    assert.equal(b.auto, 'pass');
    assert.match(b.detail, /Loading area\) preparing for 3 s, ready at \+3\.5 s/);
  });
});

describe('weapon cycle negative cases', () => {
  it('fails when fists are never visited', () => {
    const v = P.weaponCycleVerdict([{ code: 'KeyE', weapon: 28 }, { code: 'KeyE', weapon: 22 }, { code: 'KeyE', weapon: 28 }], 22);
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /never visited/);
  });
  it('cannot grade a cycle with an unreadable start or unreadable taps (partial, never pass)', () => {
    const taps = [{ code: 'KeyE', weapon: null }, { code: 'KeyE', weapon: 24 }, { code: 'KeyE', weapon: null }, { code: 'KeyE', weapon: 0 }];
    assert.equal(P.weaponCycleVerdict(taps, null).status, 'partial');
    const v = P.weaponCycleVerdict(taps, 22);
    assert.equal(v.status, 'partial');
    assert.deepEqual(v.unreadableTaps, [1, 3]);
    assert.equal(P.weaponCycleVerdict([{ code: 'KeyE', weapon: 28 }], undefined).status, 'partial');
  });
  it('is unknown when nothing changes or no id is readable', () => {
    assert.equal(P.weaponCycleVerdict([{ code: 'KeyE', weapon: 22 }, { code: 'KeyE', weapon: 22 }], 22).status, 'unknown');
    assert.equal(P.weaponCycleVerdict([{ code: 'KeyE', weapon: null }], 22).status, 'unknown');
  });
  it('fails when a tap did not change the weapon even though fists were seen', () => {
    const v = P.weaponCycleVerdict([{ code: 'KeyE', weapon: 28 }, { code: 'KeyE', weapon: 28 }, { code: 'KeyE', weapon: 0 }], 22);
    assert.equal(v.status, 'fail');
    assert.deepEqual(v.stuckTaps, [2]);
  });
});

describe('weapon cycle positive cases', () => {
  it('passes the RevolutionX cycle pistol > uzi > fists > pistol', () => {
    const v = P.weaponCycleVerdict([{ code: 'KeyE', weapon: 28 }, { code: 'KeyE', weapon: 0 }, { code: 'KeyE', weapon: 22 }], 22);
    assert.equal(v.status, 'pass');
    assert.deepEqual(v.sequence, [22, 28, 0, 22]);
  });
});

describe('dialog text negative cases', () => {
  it('detects UTF-8-as-Latin-1, replacement characters and CP1251-as-Latin-1', () => {
    assert.equal(P.classifyText('Ð\u009FÑ\u0080Ð¸Ð²ÐµÑ\u0082').mojibake, true);
    assert.equal(P.classifyText('Pro��ta').mojibake, true);
    assert.equal(P.classifyText('Ïðèâåò ìèð').mojibake, true);
  });
  it('fails a Cyrillic hook text that lost its Cyrillic in the DOM', () => {
    const v = P.dialogTextVerdict('Выберите язык / Select Language', 'Select Language');
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /Cyrillic/);
  });
  it('fails when the DOM does not carry the hook text or the hook text is mangled', () => {
    assert.equal(P.dialogTextVerdict('Welcome to the server', 'something else').status, 'fail');
    assert.equal(P.dialogTextVerdict('Ð\u009FÑ\u0080 hi', 'x').status, 'fail');
  });
  it('is unknown for an empty hook text', () => {
    assert.equal(P.dialogTextVerdict('', 'abc').status, 'unknown');
  });
});

describe('dialog text positive cases', () => {
  it('passes mixed Cyrillic and Latin text with colour codes stripped on one side', () => {
    const v = P.dialogTextVerdict('{FF0000}Выберите язык\nSelect Language', 'Выберите язык Select Language');
    assert.equal(v.status, 'pass');
    assert.equal(v.domClass.hasBothScripts, true);
  });
  it('strips colour codes', () => {
    assert.equal(P.stripColorCodes('{00FF00}ok{FFFFFF} go'), 'ok go');
  });
});

describe('receive stats parsing negative cases', () => {
  it('rejects non-objects, missing fields, negatives and non-numbers (never invents zeros)', () => {
    for (const bad of [null, undefined, 'x', 3, {}, { ...fullStats(), orderedHeld: undefined }, fullStats({ window: -1 }), fullStats({ orderedGapMaxMs: '120' }), fullStats({ windowMax: NaN }), fullStats({ rtt: -5 }), fullStats({ rtt: 'a' })]) {
      assert.equal(P.parseReceiveStats(bad), null);
    }
  });
  it('summary of nothing is unavailable, not zero', () => {
    assert.deepEqual(P.summarizeReceiveStats([]), { available: false });
    assert.deepEqual(P.summarizeReceiveStats([null, null]), { available: false });
  });
  it('recognises the ordered-hold close text', () => {
    assert.equal(P.isOrderedHoldClose('closed - ordered hold overflow'), true);
    assert.equal(P.isOrderedHoldClose('connection lost'), false);
    assert.equal(P.isOrderedHoldClose(undefined), false);
  });
});

describe('receive stats parsing keeps the wire diagnostics', () => {
  it('keeps extra finite non-negative numbers, drops other extras, never fails on them', () => {
    const a = P.parseReceiveStats(fullStats({ rtt: 61, peakDatagramsOutPerS: 541, shortLastId: 36, msSinceLastAckIn: 0, connected: true, error: 'x', bogus: -3, nan: NaN }));
    assert.equal(a.peakDatagramsOutPerS, 541);
    assert.equal(a.shortLastId, 36);
    assert.equal(a.msSinceLastAckIn, 0);
    assert.equal(a.rtt, 61);
    for (const dropped of ['connected', 'error', 'bogus', 'nan']) assert.equal(dropped in a, false, dropped);
  });
});

describe('receive stats parsing positive cases', () => {
  it('parses a receiveStats() object with rtt and summarises peaks', () => {
    const a = P.parseReceiveStats(fullStats({ rtt: 61 }));
    assert.equal(a.rtt, 61);
    const sum = P.summarizeReceiveStats([{ tMs: 0, ...a }, { tMs: 1000, ...P.parseReceiveStats(fullStats({ orderedHeld: 9, orderedHeldMax: 9, orderedGapMaxMs: 400, rtt: 80 })) }]);
    assert.equal(sum.available, true);
    assert.equal(sum.orderedHeldPeak, 9);
    assert.equal(sum.orderedGapMaxMs, 400);
    assert.equal(sum.windowPeak, 9);
    assert.equal(sum.rttMs.max, 80);
  });
});

describe('sustained mode negative cases', () => {
  const row = (i, extra = {}) => ({ tSustainMs: i * 1000, connection: 'online', heapMB: 500, workerMsgsPerS: 40, frameDeltas: [16.7, 16.7], ...extra });
  it('fails when online time is shorter than required', () => {
    const rows = Array.from({ length: 300 }, (_, i) => row(i));
    assert.equal(P.sustainedVerdict(rows, { minSeconds: 600 }).status, 'fail');
  });
  it('fails when the connection closed with the ordered-hold valve', () => {
    const rows = Array.from({ length: 700 }, (_, i) => row(i));
    const v = P.sustainedVerdict(rows, { minSeconds: 600, closeDetails: ['closed - ordered hold overflow'] });
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /ordered-hold/);
  });
  it('fails a zombie connection: online but no traffic in the last 30 s', () => {
    const rows = Array.from({ length: 700 }, (_, i) => row(i, { workerMsgsPerS: i < 650 ? 40 : 0 }));
    const v = P.sustainedVerdict(rows, { minSeconds: 600 });
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /zombie/);
  });
  it('prefers net-in frames over worker messages for liveness, and fails without any traffic counters', () => {
    const rows = Array.from({ length: 700 }, (_, i) => row(i, { netFramesPerS: i < 650 ? 100 : 0 }));
    assert.equal(P.sustainedVerdict(rows, { minSeconds: 600 }).status, 'fail');
    const none = Array.from({ length: 700 }, (_, i) => row(i, { workerMsgsPerS: null }));
    assert.match(P.sustainedVerdict(none, { minSeconds: 600 }).reason, /liveness cannot be shown/);
  });
  it('fails when traffic is present in too few seconds', () => {
    const rows = Array.from({ length: 700 }, (_, i) => row(i, { workerMsgsPerS: i % 3 === 0 || i >= 670 ? 40 : 0 }));
    const v = P.sustainedVerdict(rows, { minSeconds: 600 });
    assert.equal(v.status, 'fail');
    assert.match(v.reason, /traffic present in only/);
  });
  it('does not count offline seconds as sustained time', () => {
    const rows = Array.from({ length: 700 }, (_, i) => row(i, { connection: i < 400 ? 'online' : 'closed' }));
    const v = P.sustainedVerdict(rows, { minSeconds: 600 });
    assert.equal(v.status, 'fail');
    assert.equal(v.onlineSeconds, 400);
  });
  it('is unknown without rows and rejects an empty menu path', () => {
    assert.equal(P.sustainedVerdict([]).status, 'unknown');
    assert.throws(() => P.parseMenuPath(' , '));
    assert.throws(() => P.parseMenuPath('a,b,c,d,e'));
  });
});

describe('sustained mode positive cases', () => {
  const row = (i, extra = {}) => ({ tSustainMs: i * 1000, connection: 'online', heapMB: 500 + i * 0.01, workerMsgsPerS: 40, frameDeltas: [16.7, 16.7, 33.4], ...extra });
  it('passes 10 online minutes and reports a flat heap slope', () => {
    const rows = Array.from({ length: 610 }, (_, i) => row(i));
    const v = P.sustainedVerdict(rows, { minSeconds: 600 });
    assert.equal(v.status, 'pass');
    assert.ok(v.heapSlopeMBPerMin < 1);
  });
  it('notes a steep heap slope without failing', () => {
    const rows = Array.from({ length: 610 }, (_, i) => row(i, { heapMB: 100 + i * 2 }));
    const v = P.sustainedVerdict(rows, { minSeconds: 600 });
    assert.equal(v.status, 'pass');
    assert.match(v.reason, /check for a leak/);
  });
  it('counts connect attempts: every entry into connecting from another state (app auto-retry is a second one)', () => {
    assert.equal(P.countConnectAttempts(['closed', 'connecting', 'connecting', 'online']), 1);
    assert.equal(P.countConnectAttempts(['connecting', 'closed', 'connecting', 'online']), 2);
    assert.equal(P.countConnectAttempts([]), 0);
  });
  it('buckets rows per minute with fps, over-50ms counts and heap range', () => {
    const rows = Array.from({ length: 130 }, (_, i) => row(i, { frameDeltas: i === 61 ? [120] : [16.7], marked: i === 5 }));
    const b = P.minuteBuckets(rows);
    assert.equal(b.length, 3);
    assert.equal(b[0].seconds, 60);
    assert.equal(b[1].over100ms, 1);
    assert.equal(b[0].fpsMedian, 59.9);
  });
  it('redacts a secret even where a JSON log encoded it (quotes, backslashes)', () => {
    const secret = 'pa"ss\\word';
    const logged = JSON.stringify({ typed: secret });
    assert.equal(P.redact(logged, secret).includes('pa'), false);
  });
  it('counts only server-sent text for the Cyrillic/Latin check, not client buttons', () => {
    const c = P.serverTextClass('{FF0000}Выберите язык', 'Привет мир');
    assert.equal(c.latin, 0);
    assert.ok(c.cyrillic > 10);
    assert.equal(P.serverTextClass('Welcome', 'Привет').hasBothScripts, true);
  });
  it('parses a menu path and redacts secrets', () => {
    assert.deepEqual(P.parseMenuPath('Airports, Los Santos Airport'), ['Airports', 'Los Santos Airport']);
    assert.equal(P.redact('pw=abc123 abc123', 'abc123'), 'pw=<redacted> <redacted>');
    assert.equal(P.redact('unchanged', ''), 'unchanged');
  });
});

describe('report checklist negative cases', () => {
  const base = () => ({
    spawn: { verdict: { status: 'pass', reason: 'ok' }, respawns: [], cameraEventCount: 4, cameraFlags: [] },
    ping: { ran: true, verdict: { status: 'pass', reason: 'real' } },
    skins: { ran: true, selectionBegan: true, alignment: { status: 'aligned', offsetLabels: [] }, clicks: [{ target: 'label centre', pageChanged: true }, { target: 'tile', selectionEnded: true }] },
    teles: { ran: true, levels: [{ ok: true }, { ok: true }], moved: true, movedMetres: 2400 },
    weapons: { ran: true, verdict: { status: 'pass', reason: 'fists' } },
    dialogs: [{ status: 'pass', cyrillic: 10, latin: 12, reason: '' }],
    sustained: { ran: true, verdict: { status: 'pass', reason: '600 s' }, receive: { available: true, samples: 600, orderedHeldPeak: 3, orderedGapMaxMs: 80, windowPeak: 9 } },
  });
  const item = (list, id) => list.find((i) => i.id === id);
  it('reports not-run for scenarios that did not run, never a pass', () => {
    const list = P.buildChecklist({ spawn: null, ping: {}, skins: null, teles: null, weapons: {}, dialogs: [], sustained: {} });
    for (const id of ['2', '3a', '3b', '4', '5', '6']) assert.equal(item(list, id).auto, 'not-run', id);
    assert.equal(item(list, '1').auto, 'unknown');
  });
  it('fails the spawn item when a respawn left the camera far away even if the first spawn was fine', () => {
    const ev = base(); ev.spawn.respawns = [{ verdict: { status: 'fail', reason: 'far' } }];
    assert.equal(item(P.buildChecklist(ev), '1').auto, 'fail');
  });
  it('fails /skins on the hit-box offset defect even when a tile click worked, and when the label click does nothing but the box works', () => {
    const ev = base(); ev.skins.alignment = { status: 'offset-defect', offsetLabels: ['Next'] };
    const a = item(P.buildChecklist(ev), '3a');
    assert.equal(a.auto, 'fail');
    assert.match(a.detail, /offset labels: Next/);
    const ev2 = base(); ev2.skins.clicks = [{ target: 'label centre', pageChanged: false }, { target: 'nearest hit box centre', pageChanged: true }, { target: 'tile', selectionEnded: true }];
    assert.equal(item(P.buildChecklist(ev2), '3a').auto, 'fail');
  });
  it('records /skins selection never began as a server-side refusal (unknown, never fail) with the served state, and marks scenario errors unknown', () => {
    const ev = base(); ev.skins = { ran: true, selectionBegan: false };
    const a = item(P.buildChecklist(ev), '3a');
    assert.equal(a.auto, 'unknown');
    assert.match(a.detail, /RECORDED as a server-side refusal/);
    assert.notEqual(a.auto, 'fail');
    const gated = base(); gated.skins = { ran: true, selectionBegan: false, serverState: { dialog: { id: 12, style: 0, title: 'Welcome' }, textdrawsShown: null, selectableTextdraws: null }, chatTail: ['close the menu first'] };
    const b = item(P.buildChecklist(gated), '3a');
    assert.equal(b.auto, 'unknown');
    assert.match(b.detail, /held a dialog open \("Welcome", style 0\)/);
    assert.match(b.detail, /close the menu first/);
    const served = base(); served.skins = { ran: true, selectionBegan: false, serverState: { dialog: null, textdrawsShown: 9, selectableTextdraws: 0 } };
    const c = item(P.buildChecklist(served), '3a');
    assert.equal(c.auto, 'unknown');
    assert.match(c.detail, /9 textdraw\(s\) shown, none selectable/);
    ev.skins = { ran: true, error: 'boom' };
    assert.equal(item(P.buildChecklist(ev), '3a').auto, 'unknown');
  });
  it('fails /teles when a level failed and is partial when nothing moved', () => {
    const ev = base(); ev.teles.levels = [{ ok: true }, { ok: false }];
    assert.equal(item(P.buildChecklist(ev), '3b').auto, 'fail');
    const ev2 = base(); ev2.teles.moved = false;
    assert.equal(item(P.buildChecklist(ev2), '3b').auto, 'partial');
  });
  it('is partial when no Cyrillic dialog was seen, and fails on a mangled dialog', () => {
    const ev = base(); ev.dialogs = [{ status: 'pass', cyrillic: 0, latin: 30, reason: '' }];
    const five = item(P.buildChecklist(ev), '5');
    assert.equal(five.auto, 'partial');
    assert.match(five.detail, /NOT seen/);
    ev.dialogs.push({ status: 'fail', cyrillic: 2, latin: 0, reason: 'mangled' });
    assert.equal(item(P.buildChecklist(ev), '5').auto, 'fail');
  });
  it('downgrades a sustained pass to partial without receive stats and names the patch', () => {
    const ev = base(); ev.sustained.receive = { available: false }; ev.sustained.workerProbe = 'failed';
    const six = item(P.buildChecklist(ev), '6');
    assert.equal(six.auto, 'partial');
    assert.match(six.detail, /UNAVAILABLE/);
  });
});

describe('report checklist positive cases', () => {
  it('passes every item when all evidence is good, each with a human inspection instruction', () => {
    const ev = {
      spawn: { verdict: { status: 'pass', reason: 'ok' }, respawns: [], cameraEventCount: 4, cameraFlags: [] },
      ping: { ran: true, verdict: { status: 'pass', reason: 'real' } },
      skins: { ran: true, selectionBegan: true, alignment: { status: 'aligned', offsetLabels: [] }, clicks: [{ target: 'label centre', pageChanged: true }, { target: 'tile', selectionEnded: true }] },
      teles: { ran: true, levels: [{ ok: true }], moved: true, movedMetres: 100 },
      weapons: { ran: true, verdict: { status: 'pass', reason: 'fists' } },
      dialogs: [{ status: 'pass', cyrillic: 5, latin: 5, reason: '' }],
      sustained: { ran: true, verdict: { status: 'pass', reason: '600 s' }, receive: { available: true, samples: 600, orderedHeldPeak: 3, orderedGapMaxMs: 80, windowPeak: 9 } },
    };
    const list = P.buildChecklist(ev);
    assert.deepEqual(list.map((i) => i.id), ['1', '2', '3a', '3b', '4', '5', '6']);
    for (const entry of list) { assert.equal(entry.auto, 'pass', entry.id); assert.ok(entry.human.length > 10); }
  });
});

describe('report checklist hardened negative cases', () => {
  const base = () => ({
    spawn: { verdict: { status: 'pass', reason: 'ok' }, respawns: [], farEpisodes: [], cameraEventCount: 4, cameraFlags: [] },
    ping: { ran: true, verdict: { status: 'pass', reason: 'real' } },
    skins: { ran: true, selectionBegan: true, alignment: { status: 'aligned', offsetLabels: [] }, clicks: [{ target: 'label centre', pageChanged: true }, { target: 'tile', selectionEnded: true }] },
    teles: { ran: true, levels: [{ ok: true }], moved: true, movedMetres: 100, healthAfter: 100 },
    weapons: { ran: true, verdict: { status: 'pass', reason: 'fists' }, reverse: { status: 'pass', reason: 'ok' } },
    dialogs: [{ status: 'pass', cyrillic: 5, latin: 5, reason: '' }],
    sustained: { ran: true, requestedMinutes: 10, verdict: { status: 'pass', reason: '600 s' }, receive: { available: true, samples: 600, orderedHeldPeak: 3, orderedGapMaxMs: 80, windowPeak: 9 } },
  });
  const item = (list, id) => list.find((i) => i.id === id);
  it('does not pass item 1 when a later far-camera episode exists', () => {
    const ev = base(); ev.spawn.farEpisodes = [{ startMs: 60000, durationS: 5, maxDistM: 900 }]; ev.spawn.spawnAtMs = 0;
    const one = item(P.buildChecklist(ev), '1');
    assert.equal(one.auto, 'partial');
    assert.match(one.detail, /far-camera episode/);
  });
  it('does not pass /skins with no labels, with no Next label click, or with tiles covered by other UI', () => {
    const noLabels = base(); noLabels.skins.alignment = { status: 'no-labels', offsetLabels: [] };
    assert.equal(item(P.buildChecklist(noLabels), '3a').auto, 'partial');
    const noNext = base(); noNext.skins.clicks = [{ target: 'tile', selectionEnded: true }];
    assert.equal(item(P.buildChecklist(noNext), '3a').auto, 'partial');
    const covered = base(); covered.skins.tilesCoveredByOtherUi = [{ key: 'g1' }];
    assert.equal(item(P.buildChecklist(covered), '3a').auto, 'pass', 'covered tiles are an app layout finding, not a harness failure');
  });
  it('does not pass /skins when the Next click did nothing and no box click worked, or when only a tile click worked', () => {
    const ev = base(); ev.skins.clicks = [{ target: 'label centre', pageChanged: false }, { target: 'tile', selectionEnded: true }];
    assert.equal(item(P.buildChecklist(ev), '3a').auto, 'partial');
    const ev2 = base(); ev2.skins.clicks = [{ target: 'label centre', pageChanged: false }, { target: 'nearest hit box centre', pageChanged: false }, { target: 'tile', selectionEnded: true }];
    assert.equal(item(P.buildChecklist(ev2), '3a').auto, 'partial');
  });
  it('does not pass /teles when the player has 0 health afterwards', () => {
    const ev = base(); ev.teles.healthAfter = 0;
    assert.equal(item(P.buildChecklist(ev), '3b').auto, 'partial');
  });
  it('does not pass item 4 when the Q reverse cycle failed or was unreadable', () => {
    const ev = base(); ev.weapons.reverse = { status: 'fail', reason: 'stuck' };
    assert.equal(item(P.buildChecklist(ev), '4').auto, 'fail');
    ev.weapons.reverse = { status: 'partial', reason: 'unreadable' };
    assert.equal(item(P.buildChecklist(ev), '4').auto, 'partial');
  });
  it('caps item 6 at partial when fewer than 10 minutes were requested', () => {
    const ev = base(); ev.sustained.requestedMinutes = 1;
    const six = item(P.buildChecklist(ev), '6');
    assert.equal(six.auto, 'partial');
    assert.match(six.detail, /ONLY 1 minute/);
  });
});

describe('auto-retry guard negative cases', () => {
  it('does not treat the initial closed state, or no state at all, as a refusal', () => {
    assert.equal(P.closedAfterConnect([]), false);
    assert.equal(P.closedAfterConnect(['closed']), false);
    assert.equal(P.closedAfterConnect(['closed', 'closed']), false);
  });
  it('detects a refusal at the first closed after connecting, even before any session state', () => {
    assert.equal(P.closedAfterConnect(['closed', 'connecting', 'closed']), true);
    assert.equal(P.closedAfterConnect(['connecting', 'online', 'closed']), true);
  });
});

describe('auto-retry guard positive cases', () => {
  it('stays false while connecting or online without a close', () => {
    assert.equal(P.closedAfterConnect(['closed', 'connecting', 'online']), false);
  });
});

describe('run-2 findings negative cases', () => {
  const item = (list, id) => list.find((i) => i.id === id);
  it('reports /teles as unknown (never fail) when no dialog appeared, and quotes what the server said', () => {
    const list = P.buildChecklist({ teles: { ran: true, levels: [{ level: 1, shown: false, chatTail: ['* Sorry, you must close the menu first... press ESC'] }], moved: false, movedMetres: 0, healthAfter: 100 } });
    const t = item(list, '3b');
    assert.equal(t.auto, 'unknown');
    assert.match(t.detail, /close the menu first/);
    assert.match(t.detail, /never tested/);
  });
  it('does not pass /skins when own labels could not be compared', () => {
    const ev = { skins: { ran: true, selectionBegan: true, alignment: { status: 'no-own-labels', offsetLabels: [] }, clicks: [{ target: 'label centre', pageChanged: true }, { target: 'tile', selectionEnded: true }] } };
    assert.equal(item(P.buildChecklist(ev), '3a').auto, 'partial');
  });
  it('item 6 keeps FAIL on a lost connection but names the loss, the close reason and where the last 60 s are', () => {
    const verdict = P.sustainedVerdict(Array.from({ length: 200 }, (_, i) => ({ tSustainMs: i * 1000, connection: i < 190 ? 'online' : 'closed', heapMB: 500, workerMsgsPerS: 40 })), { minSeconds: 600, closeDetails: ['connection lost (reliable message unacknowledged)'] });
    assert.equal(verdict.status, 'fail');
    assert.match(verdict.reason, /reliable message unacknowledged/);
    const six = item(P.buildChecklist({ sustained: { ran: true, requestedMinutes: 10, verdict, endedEarly: { afterMs: 197491, detail: 'connection lost (reliable message unacknowledged)' }, onlineSeconds: 190, receive: { available: true, samples: 1, orderedHeldPeak: 0, orderedGapMaxMs: 0, windowPeak: 0 } } }), '6');
    assert.equal(six.auto, 'fail');
    assert.match(six.detail, /CONNECTION LOST after 197 s/);
    assert.match(six.detail, /final-60s\.json/);
  });
});

describe('run-3 findings negative cases', () => {
  const item = (list, id) => list.find((i) => i.id === id);
  const sus = (over = {}) => ({ sustained: { ran: true, requestedMinutes: 10, verdict: { status: 'pass', reason: 'ok' }, observedSeconds: 600, dialogOpenSeconds: 0, selectingSeconds: 0, receive: { available: true, samples: 5, orderedHeldPeak: 0, orderedGapMaxMs: 0, windowPeak: 0 }, ...over } });
  it('does not pass item 6 when a dialog stayed open for the sustain (the run-3 case: /teles dialog open for all 8 minutes)', () => {
    const six = item(P.buildChecklist(sus({ dialogOpenSeconds: 600 })), '6');
    assert.equal(six.auto, 'partial');
    assert.match(six.detail, /DIALOG OR SELECTION WAS OPEN for 600 of 600/);
  });
  it('does not pass item 6 when a selection mode was open for 10% of the seconds, but ignores a short blip', () => {
    assert.equal(item(P.buildChecklist(sus({ selectingSeconds: 60 })), '6').auto, 'partial');
    assert.equal(item(P.buildChecklist(sus({ selectingSeconds: 5 })), '6').auto, 'pass');
  });
  it('names the dialog that did not respond and the level in the /teles detail, and a dialog left open', () => {
    const te = { ran: true, levels: [{ level: 1, shown: true, ok: true }, { level: 2, shown: true, ok: false, error: 'the dialog did not respond to the button click or the Enter key' }], moved: false, movedMetres: 0, healthAfter: 100, closeDialogs: { openAfter: true } };
    const t = item(P.buildChecklist({ teles: te }), '3b');
    assert.equal(t.auto, 'fail');
    assert.match(t.detail, /level 2: the dialog did not respond/);
    assert.match(t.detail, /STILL OPEN/);
  });
  it('collects no app findings from clean evidence', () => {
    assert.deepEqual(P.collectAppFindings({}), []);
    assert.deepEqual(P.collectAppFindings({ skins: { alignment: { status: 'aligned' }, tilesCoveredByOtherUi: [] }, teles: { appFindings: [] } }), []);
  });
});

describe('run-3 findings positive cases', () => {
  const item = (list, id) => list.find((i) => i.id === id);
  it('records covered tiles as an app finding with what covers them, and passes 3a with a note', () => {
    const ev = { skins: { ran: true, selectionBegan: true, alignment: { status: 'aligned', offsetLabels: [] }, clicks: [{ target: 'label centre', pageChanged: true }, { target: 'tile', selectionEnded: true }], tilesCoveredByOtherUi: [{ key: 'p63', reaches: { insideTestid: 'mp-chat-panel' } }, { key: 'p65', reaches: { insideTestid: 'mp-chat-panel' } }] } };
    const a = item(P.buildChecklist(ev), '3a');
    assert.equal(a.auto, 'pass');
    assert.match(a.detail, /APP LAYOUT FINDING: 2 tile hit box centre\(s\) are under other UI \(mp-chat-panel\)/);
    const findings = P.collectAppFindings(ev);
    assert.equal(findings[0].count, 2);
    assert.deepEqual(findings[0].coveredBy, ['mp-chat-panel']);
  });
  it('passes through dialog-button findings from the teles scenario and flags a label offset', () => {
    const f = P.collectAppFindings({ skins: { alignment: { status: 'offset-defect', offsetLabels: ['Next'] } }, teles: { appFindings: [{ kind: 'dialog button click produced no dialog event', level: 1 }] } });
    assert.deepEqual(f.map((x) => x.kind), ['textdraw label drawn outside its own hit box', 'dialog button click produced no dialog event']);
  });
  it('states the activity mode in the item 6 detail', () => {
    const ev = { sustained: { ran: true, requestedMinutes: 10, verdict: { status: 'pass', reason: 'ok' }, observedSeconds: 600, receive: { available: true, samples: 1, orderedHeldPeak: 0, orderedGapMaxMs: 0, windowPeak: 0 }, activity: { enabled: true, intervalS: 20, actions: [{ key: 'KeyW' }, { skipped: 'dialog open' }, { key: 'KeyS' }] } } };
    assert.match(item(P.buildChecklist(ev), '6').detail, /activity on \(2 real taps every 20 s\)/);
    assert.match(item(P.buildChecklist({ sustained: { ran: true, requestedMinutes: 10, verdict: { status: 'pass', reason: 'ok' }, receive: { available: true, samples: 1, orderedHeldPeak: 0, orderedGapMaxMs: 0, windowPeak: 0 } } }), '6').detail, /idle \(no input during sustain\)/);
  });
});

describe('run-5 /teles negative cases', () => {
  const item = (list, id) => list.find((i) => i.id === id);
  it('fails 3b when the real click needed the Enter fallback, even though the player moved', () => {
    const te = { ran: true, levels: [{ level: 1, shown: true, ok: false, usedEnterFallback: true, error: 'the real button click did not answer the dialog; only the Enter fallback did' }], moved: true, movedMetres: 2400, healthAfter: 100, closeDialogs: { openAfter: false } };
    const t = item(P.buildChecklist({ teles: te }), '3b');
    assert.equal(t.auto, 'fail');
    assert.match(t.detail, /real button click did NOT work at level 1 and only the Enter fallback answered/);
  });
  it('does not pass 3b when the player did not move even though every level clicked fine', () => {
    const te = { ran: true, levels: [{ level: 1, shown: true, ok: true }], moved: false, movedMetres: 0, healthAfter: 100 };
    assert.equal(item(P.buildChecklist({ teles: te }), '3b').auto, 'partial');
  });
});

describe('run-5 /teles positive cases', () => {
  it('passes 3b with real clicks on every level and a position change', () => {
    const te = { ran: true, levels: [{ level: 1, shown: true, ok: true }, { level: 2, shown: true, ok: true }], moved: true, movedMetres: 2400, healthAfter: 100 };
    assert.equal(P.buildChecklist({ teles: te }).find((i) => i.id === '3b').auto, 'pass');
  });
});

describe('report checklist hardened positive cases', () => {
  it('still passes item 6 for a 10 minute run with receive stats and liveness', () => {
    const ev = { sustained: { ran: true, requestedMinutes: 10, verdict: { status: 'pass', reason: 'ok' }, receive: { available: true, samples: 5, orderedHeldPeak: 1, orderedGapMaxMs: 1, windowPeak: 1 } } };
    assert.equal(P.buildChecklist(ev).find((i) => i.id === '6').auto, 'pass');
  });
});

describe('classifyRegistrationDialog negative cases (nothing is typed)', () => {
  const stops = (o) => P.classifyRegistrationDialog(o).kind;
  it('stops on every external identity or payment ask', () => {
    for (const body of ['Enter your e-mail address', 'Введите ваш e-mail', 'Укажите электронную почту', 'Solve the captcha: 4F7A', 'Введите капчу', 'Enter your phone number', 'Введите номер телефона', 'Enter the verification code we sent', 'Введите код подтверждения', 'Enter your credit card number']) {
      assert.equal(stops({ style: 1, title: 'Registration', body }), 'external', body);
    }
  });
  it('stops on discord/forum/referral asks in an input dialog but not in a message dialog', () => {
    for (const body of ['Your Discord tag', 'Ник на форуме', 'Referral code', 'Введите промокод']) assert.equal(stops({ style: 1, title: 'x', body }), 'external', body);
    assert.equal(stops({ style: 0, title: 'Welcome', body: 'Join our Discord and forum' }), 'ok');
  });
  it('stops on a rejected input instead of retrying it', () => {
    for (const body of ['Wrong password, 2 attempts left', 'Пароли не совпадают', 'The passwords do not match', 'Password too short']) assert.equal(stops({ style: 3, title: 'Login', body }), 'rejected', body);
  });
  it('stops on an input dialog of unrecognised purpose (the Valrise name dialog)', () => {
    assert.equal(stops({ style: 1, title: 'Adjust Name', body: 'Your name must be formatted as Firstname_Lastname' }), 'unknown');
    assert.equal(stops({ style: 1, title: 'x', body: '' }), 'unknown');
  });
  it('does not strip a confirm-password ask as external ("подтвердите пароль")', () => {
    assert.equal(stops({ style: 1, title: 'x', body: 'Подтвердите пароль' }), 'password');
  });
});

describe('classifyRegistrationDialog positive cases', () => {
  it('recognises the real registration prompts seen on WTLS, RDS and Trinity', () => {
    assert.equal(P.classifyRegistrationDialog({ style: 3, title: 'Register', body: '{ffffff}Welcome\n{cb3694}Please enter a password to register the game account.' }).kind, 'password');
    assert.equal(P.classifyRegistrationDialog({ style: 1, title: 'Регистрация', body: 'Для продолжения введите ваш будущий пароль в поле ниже:\n• Длина пароля должна состоять от 6 до 20 символов' }).kind, 'password');
    assert.equal(P.classifyRegistrationDialog({ style: 1, title: '{34C924}Trinity GTA', body: 'Сейчас вам необходимо придумать пароль и ввести его в поле, находящееся ниже:' }).kind, 'password');
  });
  it('answers an age ask with the fake value only', () => {
    const c = P.classifyRegistrationDialog({ style: 1, title: 'Возраст', body: 'Введите ваш возраст' });
    assert.equal(c.kind, 'age');
    assert.equal(c.text, P.FAKE_AGE);
    assert.equal(P.classifyRegistrationDialog({ style: 1, title: 'Age', body: 'How old are you?' }).text, '27');
  });
  it('lets list and message dialogs through', () => {
    assert.equal(P.classifyRegistrationDialog({ style: 2, title: 'Пол', body: 'Мужской\nЖенский' }).kind, 'ok');
    assert.equal(P.classifyRegistrationDialog({ style: 0, title: 'Rules', body: 'Be nice' }).kind, 'ok');
  });
});

describe('pickTextdrawHit negative cases', () => {
  const hit = (key, text, x = 0) => ({ key, rect: rect(x, 0, 40, 20), info: { text } });
  it('matches nothing for an empty, blank or non-string needle, or a non-array hit list', () => {
    const hits = [hit('g1', 'SPAWN CHARACTER')];
    assert.equal(P.pickTextdrawHit(hits, ''), null);
    assert.equal(P.pickTextdrawHit(hits, '   '), null);
    assert.equal(P.pickTextdrawHit(hits, undefined), null);
    assert.equal(P.pickTextdrawHit(null, 'spawn'), null);
    assert.equal(P.pickTextdrawHit(undefined, 'spawn'), null);
  });
  it('skips hits without info or with a non-string text (boxes, model tiles) instead of throwing', () => {
    const hits = [{ key: 'box', rect: rect(0, 0, 10, 10) }, { key: 'tile', rect: rect(10, 0, 10, 10), info: null }, { key: 'odd', rect: rect(20, 0, 10, 10), info: {} }];
    assert.equal(P.pickTextdrawHit(hits, 'spawn'), null);
  });
  it('returns null when no textdraw contains the needle', () => {
    assert.equal(P.pickTextdrawHit([hit('g1', 'VALRISE CHARACTER SELECTION')], 'SPAWN CHARACTER'), null);
  });
});

describe('pickTextdrawHit positive cases', () => {
  const hit = (key, text, x = 0) => ({ key, rect: rect(x, 0, 40, 20), info: { text } });
  it('finds the Valrise spawn textdraw case-insensitively as a substring and returns the whole hit', () => {
    const found = P.pickTextdrawHit([hit('g0', 'VALRISE'), hit('g1', 'SPAWN CHARACTER', 10)], 'spawn character');
    assert.equal(found.key, 'g1');
    assert.equal(found.info.text, 'SPAWN CHARACTER');
    assert.equal(P.pickTextdrawHit([hit('g1', 'SPAWN CHARACTER', 10)], 'SPAWN').key, 'g1');
  });
  it('matches through colour codes and extra whitespace (the same normalization the alignment uses)', () => {
    assert.equal(P.pickTextdrawHit([hit('g1', '~w~SPAWN  {FFFFFF}CHARACTER~n~')], 'spawn character').key, 'g1');
  });
  it('returns the first matching hit in draw order', () => {
    assert.equal(P.pickTextdrawHit([hit('a', 'SPAWN'), hit('b', 'SPAWN', 10)], 'spawn').key, 'a');
  });
});
