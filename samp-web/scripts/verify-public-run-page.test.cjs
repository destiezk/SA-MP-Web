'use strict';
/** Runs the harness's page-side DOM readers against a jsdom replica of the real markup (selectors, not layout). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const PG = require('./verify-public-run-page.cjs');

const jsdomPath = path.resolve(__dirname, '../../opensa-main/node_modules/jsdom');
const hasJsdom = fs.existsSync(jsdomPath);
const maybe = hasJsdom ? it : it.skip;
const { JSDOM } = hasJsdom ? require(jsdomPath) : {};

/** Build a window; elements carry data-rect="x,y,w,h" which getBoundingClientRect reports. */
function windowOf(html, hooks = {}) {
  const dom = new JSDOM('<!doctype html><body>' + html + '</body>', { pretendToBeVisual: true, runScripts: 'outside-only' });
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = function rect() {
    const [x, y, width, height] = (this.getAttribute('data-rect') || '0,0,0,0').split(',').map(Number);
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
  };
  window.document.elementFromPoint = (px, py) => [...window.document.querySelectorAll('[data-rect]')].reverse().find((el) => {
    const r = el.getBoundingClientRect();
    return px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
  }) || null;
  Object.assign(window, hooks);
  return window;
}
/** Evaluate inside the jsdom realm like Playwright does, and return a plain (same-realm) copy of the result. */
const run = (window, fn, arg) => {
  const out = window.eval('(' + fn.toString() + ')')(arg);
  return out === undefined ? out : JSON.parse(JSON.stringify(out));
};

const board = (rows) => '<table><thead><tr><th>ID</th><th>Name</th><th>Score</th><th>Ping</th></tr></thead><tbody>'
  + rows.map((r) => '<tr style="background-color: ' + (r.local ? 'rgba(255, 255, 255, 0.10)' : 'transparent') + '"><td>' + r.id + '</td><td>' + r.name + '</td><td>' + r.score + '</td><td>' + r.ping + '</td></tr>').join('')
  + '</tbody></table>';

describe('page readers negative cases', () => {
  maybe('scoreboardRead returns null without the table or with other headers', () => {
    assert.equal(run(windowOf('<p>none</p>'), PG.scoreboardRead, 3), null);
    assert.equal(run(windowOf('<table><thead><tr><th>ID</th><th>Name</th></tr></thead></table>'), PG.scoreboardRead, 3), null);
  });
  maybe('scoreboardRead reports the 65535 sentinel and dashes as plain text, never repairs them', () => {
    const w = windowOf(board([{ id: 2, name: 'me', score: '-', ping: '65535', local: true }, { id: 5, name: 'other', score: '-', ping: '-' }]));
    const read = run(w, PG.scoreboardRead, 2);
    assert.equal(read.own.ping, '65535');
    assert.equal(read.sample[1].ping, '-');
    assert.equal(read.own.highlighted, true);
  });
  maybe('scoreboardRead prints the current panel\'s dash for an unknown own ping as a dash (the sentinel is only visible in the hook)', () => {
    const w = windowOf(board([{ id: 2, name: 'me', score: '-', ping: '-', local: true }]));
    const read = run(w, PG.scoreboardRead, 2);
    assert.equal(read.own.ping, '-');
    assert.equal(read.ownBy, 'id');
  });
  maybe('scoreboardRead skips the gap row shown before a pinned local row', () => {
    const html = board([{ id: 1, name: 'a', score: 4, ping: 90 }, { id: 2, name: 'me', score: 0, ping: 48, local: true }])
      .replace('<tr style="background-color: rgba(255, 255, 255, 0.10)">', '<tr class="sa-scoreboard-gap"><td colspan="4">...</td></tr><tr style="background-color: rgba(255, 255, 255, 0.10)">');
    const read = run(windowOf(html), PG.scoreboardRead, 2);
    assert.equal(read.rows, 2);
    assert.deepEqual(read.sample.map((r) => r.id), ['1', '2']);
    assert.equal(read.own.ping, '48');
  });
  maybe('scoreboardRead finds no own row when the id is absent and nothing is highlighted', () => {
    const read = run(windowOf(board([{ id: 5, name: 'a', score: 1, ping: 50 }])), PG.scoreboardRead, 99);
    assert.equal(read.own, null);
  });
  maybe('passwordFieldState is false for a text input, outside the dialog, or when nothing is focused', () => {
    const dialog = (type) => '<div style="max-height: 70%; min-width: 340px"><div>t</div><div></div><input id="i" type="' + type + '"></div>';
    const w = windowOf(dialog('text'));
    w.document.getElementById('i').focus();
    assert.equal(run(w, PG.passwordFieldState).focusedIsPassword, false);
    const w2 = windowOf('<input id="i" type="password">');
    w2.document.getElementById('i').focus();
    assert.equal(run(w2, PG.passwordFieldState).focusedIsPassword, false, 'password input outside the dialog panel');
    assert.equal(run(windowOf(dialog('password')), PG.passwordFieldState).focusedIsPassword, false, 'not focused');
  });
  maybe('textdrawGeometry is empty outside selection mode and tolerates a missing hook', () => {
    const g = run(windowOf('<div></div>'), PG.textdrawGeometry);
    assert.deepEqual([g.hits, g.labels, g.boxes, g.frames], [[], [], [], []]);
    assert.equal(g.selecting, null);
  });
  maybe('dialogGeometry returns null without a dialog panel', () => {
    assert.equal(run(windowOf('<div style="max-height: 50%"></div>'), PG.dialogGeometry), null);
  });
  maybe('weaponRead and localSkin survive missing hooks', () => {
    const w = windowOf('<div></div>');
    assert.deepEqual(run(w, PG.weaponRead), { wire: null, hud: null });
    assert.equal(run(w, PG.localSkin), null);
    assert.equal(run(w, PG.localPosition), null);
  });
});

describe('raw textdraw capture negative cases', () => {
  maybe('textdrawRawRead and textdrawLayerDump are empty/not-found without a meter or overlay', () => {
    const w = windowOf('<div></div>');
    assert.deepEqual(run(w, PG.textdrawRawRead).draws, []);
    assert.deepEqual(run(w, PG.textdrawLayerDump), { found: false, candidates: 0 });
  });
  maybe('a pointer-events:none container that is not the overlay (no overflow hidden / user-select none) is ignored', () => {
    const w = windowOf('<div style="position: absolute; pointer-events: none"></div>');
    assert.equal(run(w, PG.textdrawLayerDump).found, false);
  });
  maybe('a hidden textdraw disappears from the raw store', () => {
    const handlers = {};
    const mp = { onWorldEvent() {}, onCamera() {}, onSpectate() {}, onTextdrawSelect() {}, onPlayerEffect() {}, onDialog() {}, onTextdraw: (cb) => { handlers.td = cb; } };
    const w = windowOf('<div></div>', { __opensaMp: { mp }, Worker: class {}, requestAnimationFrame() {}, PerformanceObserver: class { observe() {} } });
    w.eval('(' + PG.installMeter.toString() + ')()');
    w.eval('(' + PG.subscribeLive.toString() + ')()');
    const data = { PlayerTextDraw: false, TextDrawID: 7, Text: 'x', Style: 1 };
    handlers.td({ type: 'show', data }); handlers.td({ type: 'hide', data });
    assert.equal(run(w, PG.textdrawRawRead).count, 0);
  });
});

describe('dialog event counter negative cases', () => {
  maybe('readState reports a null counter without the meter, and no hooks without __opensaMp', () => {
    const r = run(windowOf('<div></div>'), PG.readState);
    assert.equal(r.hooks, false);
    assert.equal(r.dialogEventsTotal, undefined);
  });
  maybe('probePoint reports no button when the point is on a plain element', () => {
    const w = windowOf('<div data-rect="0,0,100,100"></div><button data-rect="200,200,80,24">Teleport</button>');
    assert.equal(run(w, PG.probePoint, { x: 50, y: 50 }).insideButton, null);
  });
});

describe('pointer and click counter readers negative cases', () => {
  maybe('dialogClicksRead is null when the app exposes no counters, and pointerState reports no lock', () => {
    const w = windowOf('<div></div>');
    assert.equal(run(w, PG.dialogClicksRead), null);
    assert.equal(run(w, PG.pointerState).lockedTag, null);
  });
  maybe('dialogGeometry reports no header and no selected index for a plain list', () => {
    const html = '<div style="max-height: 70%; min-width: 340px" data-rect="0,0,100,100"><div>t</div><div data-rect="0,10,100,80"><div style="cursor: pointer" data-rect="0,10,100,20">a</div></div></div>';
    const g = run(windowOf(html), PG.dialogGeometry);
    assert.deepEqual(g.headers, []);
    assert.equal(g.selectedIndex, -1);
  });
});

describe('pointer and click counter readers positive cases', () => {
  maybe('dialogClicksRead clones the counters and pointerState names the locked element', () => {
    const w = windowOf('<canvas id="c"></canvas>', { __opensaDialogClicks: { events: { click: { total: 2 } }, buttonHandlerRuns: 1 } });
    assert.equal(run(w, PG.dialogClicksRead).events.click.total, 2);
    Object.defineProperty(w.document, 'pointerLockElement', { get: () => w.document.getElementById('c') });
    assert.equal(run(w, PG.pointerState).lockedTag, 'CANVAS');
  });
  maybe('dialogGeometry reports the TABLIST header line and the selected row index', () => {
    const html = '<div style="max-height: 70%; min-width: 340px" data-rect="0,0,400,200"><div>Teleports</div><div data-rect="0,10,400,150">'
      + '<div data-rect="0,10,400,20">Name\tPlayers</div>'
      + '<div style="cursor: pointer" data-rect="0,30,400,20">Spawn</div>'
      + '<div style="cursor: pointer; background-color: rgba(255,255,255,0.22)" data-rect="0,50,400,20">Ramp</div></div></div>';
    const g = run(windowOf(html), PG.dialogGeometry);
    assert.deepEqual(g.headers, ['Name\tPlayers']);
    assert.equal(g.selectedIndex, 1);
    assert.deepEqual(g.rows.map((r) => r.text), ['Spawn', 'Ramp']);
  });
  maybe('pageSample is not run here, but the destination hook shape feeds cameraReference: the slim destination keeps state, source and rounded target', () => {
    const api = { mp: { onWorldEvent() {} }, destination: () => ({ state: 'preparing', source: 'spawn', target: [103.04, 4.06, 0], generation: 2, pendingObjectIds: [1, 2], error: null }) };
    const w = windowOf('<div></div>', { __opensaMp: api });
    const fn = PG.pageSample.toString();
    assert.match(fn, /api\.destination\(\)/);
    assert.match(fn, /pointerLocked/);
    assert.ok(w);
  });
});

// Markup of the TABLIST layout, written from hud/dialog-tab-table.tsx (<table>, <thead><tr><th scope=col>, <tbody><tr aria-selected><td>).
const tablist = (selected, withHeader = true) => '<div style="max-height: 70%; min-width: 340px" data-rect="100,100,500,400"><div>Teleports</div>'
  + '<div data-rect="100,140,500,300"><table data-rect="100,140,500,300">'
  + (withHeader ? '<thead><tr data-rect="100,140,500,20"><th scope="col" data-rect="100,140,300,20">Name</th><th scope="col" data-rect="400,140,200,20">Total: 5</th></tr></thead>' : '')
  + '<tbody>' + ['Spawn|1', 'Vehicle Jumps|2', 'Stunts|3'].map((row, i) => '<tr aria-selected="' + (i === selected) + '" style="cursor: pointer' + (i === selected ? '; background-color: rgba(255, 255, 255, 0.22)' : '') + '" data-rect="100,' + (160 + i * 20) + ',500,20">' + row.split('|').map((c, j) => '<td data-rect="' + (100 + j * 300) + ',' + (160 + i * 20) + ',200,20">' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>'
  + '<button data-rect="120,420,80,24">Select</button><button data-rect="220,420,80,24">Cancel</button></div>';

describe('tablist dialog layout negative cases', () => {
  maybe('a table without a header gives no headers, and a body without a table keeps the list reader (layout list)', () => {
    const g = run(windowOf(tablist(0, false)), PG.dialogGeometry);
    assert.deepEqual(g.headers, []);
    assert.equal(g.layout, 'table');
    const list = run(windowOf('<div style="max-height: 70%; min-width: 340px"><div>t</div><div><div style="cursor: pointer" data-rect="0,0,10,10">a</div></div></div>'), PG.dialogGeometry);
    assert.equal(list.layout, 'list');
    assert.equal(list.rows.length, 1);
  });
  maybe('header cells are never rows, and the old pointer-cursor reader would have found none (the run-3 defect)', () => {
    const g = run(windowOf(tablist(1)), PG.dialogGeometry);
    assert.equal(g.rows.length, 3, 'only tbody rows');
    assert.ok(g.rows.every((r) => !/Name|Total/.test(r.text)));
  });
  maybe('no row is selected when no tr carries aria-selected true or the highlight', () => {
    const g = run(windowOf(tablist(-1)), PG.dialogGeometry);
    assert.equal(g.selectedIndex, -1);
  });
});

describe('tablist dialog layout positive cases', () => {
  maybe('reads the table rows (cells joined with a tab), the header line, the selected row by aria-selected, and the row rects for real clicks', () => {
    const g = run(windowOf(tablist(2)), PG.dialogGeometry);
    assert.equal(g.layout, 'table');
    assert.deepEqual(g.rows.map((r) => r.text), ['Spawn\t1', 'Vehicle Jumps\t2', 'Stunts\t3']);
    assert.deepEqual(g.headers, ['Name\tTotal: 5']);
    assert.equal(g.selectedIndex, 2);
    assert.deepEqual(g.rows[1].rect.y, 180);
    assert.equal(g.rows[1].rect.cy, 190);
    assert.deepEqual(g.buttons.map((b) => b.text), ['Select', 'Cancel']);
  });
  maybe('a list-div body and a table body both read through the same function (RevolutionX and Stunt Earth)', () => {
    const list = run(windowOf('<div style="max-height: 70%; min-width: 340px" data-rect="0,0,400,200"><div>t</div><div data-rect="0,10,400,150"><div style="cursor: pointer; background-color: rgba(255,255,255,0.22)" data-rect="0,10,400,20">Airports</div><div style="cursor: pointer" data-rect="0,30,400,20">Stunts</div></div></div>'), PG.dialogGeometry);
    assert.deepEqual([list.layout, list.rows.length, list.selectedIndex], ['list', 2, 0]);
    const table = run(windowOf(tablist(0)), PG.dialogGeometry);
    assert.deepEqual([table.layout, table.rows.length, table.selectedIndex], ['table', 3, 0]);
  });
});

describe('tablist markup source guard', () => {
  const fs = require('node:fs'), path = require('node:path');
  const file = path.resolve(__dirname, '../../opensa-main/apps/web/src/ui/hud/dialog-tab-table.tsx');
  const strict = process.env.PUBLIC_RUN_REQUIRE_ARCHIVE === '1';
  const present = fs.existsSync(file);
  it('the app still renders the TABLIST as <table><thead><th scope=col>/<tbody><tr aria-selected><td> (the page reader depends on it)' + (present ? '' : ' (SKIPPED: dialog-tab-table.tsx missing)'), (t) => {
    if (!present) { if (strict) assert.fail('PUBLIC_RUN_REQUIRE_ARCHIVE=1 but missing: ' + file); t.skip('SKIPPED: ' + file + ' missing'); return; }
    const src = fs.readFileSync(file, 'utf8');
    for (const needle of ['<table', '<thead>', '<tbody>', 'aria-selected={', "header ? 'th' : 'td'", "scope={header ? 'col' : undefined}", 'onClick={() => onSelect(index)}']) assert.ok(src.includes(needle), 'dialog-tab-table.tsx no longer contains: ' + needle);
    const reader = PG.dialogGeometry.toString();
    for (const needle of ["querySelector('table')", 'thead tr', 'tbody tr', "getAttribute('aria-selected')"]) assert.ok(reader.includes(needle), 'dialogGeometry no longer reads: ' + needle);
  });
});

describe('hook snapshot negative cases', () => {
  maybe('returns nulls without the hooks and records an error instead of throwing when a hook throws', () => {
    const none = run(windowOf('<div></div>'), PG.hookSnapshots);
    assert.deepEqual([none.spawnPlacement, none.audio, none.textdrawImages, none.errors], [null, null, null, []]);
    const bad = run(windowOf('<div></div>', { __opensaMp: { spawnPlacement() { throw new Error('boom'); } }, __opensaTextdrawImages: () => { throw new Error('nope'); } }), PG.hookSnapshots);
    assert.equal(bad.spawnPlacement, null);
    assert.equal(bad.errors.length, 2);
    assert.match(bad.errors[0], /spawnPlacement: boom/);
  });
});

describe('hook snapshot positive cases', () => {
  maybe('clones spawnPlacement (history trimmed to 60), the audio rejection counters and the textdraw image hook in every supported shape', () => {
    const history = Array.from({ length: 100 }, (_, i) => ({ i }));
    const w = windowOf('<div></div>', { __opensaMp: { spawnPlacement: () => ({ streamingFocus: 'scriptCamera', history }) }, __opensaAudio: { counts: { streams: 2, streamsRejected: 1 }, rejectedStreamUrls: ['GET /%s'] }, __opensaTextdrawImages: { snapshot: () => ({ loaded: 3 }) } });
    const h = run(w, PG.hookSnapshots);
    assert.equal(h.spawnPlacement.streamingFocus, 'scriptCamera');
    assert.equal(h.spawnPlacement.history.length, 60);
    assert.equal(h.spawnPlacement.history[59].i, 99);
    assert.deepEqual([h.audio.streamsRejected, h.audio.rejectedStreamUrls], [1, ['GET /%s']]);
    assert.deepEqual(h.textdrawImages, { loaded: 3 });
    assert.deepEqual(run(windowOf('<div></div>', { __opensaTextdrawImages: () => ({ fn: true }) }), PG.hookSnapshots).textdrawImages, { fn: true });
    assert.deepEqual(run(windowOf('<div></div>', { __opensaTextdrawImages: { plain: 1 } }), PG.hookSnapshots).textdrawImages, { plain: 1 });
  });
});

describe('dialog event counter positive cases', () => {
  maybe('every dialog show and close event increments the counter and readState exposes it', () => {
    const handlers = {};
    const mp = { onWorldEvent() {}, onCamera() {}, onSpectate() {}, onTextdrawSelect() {}, onPlayerEffect() {}, onTextdraw() {}, onDialog: (cb) => { handlers.d = cb; }, currentDialog: () => null };
    const api = { mp, session: () => ({}), classInfo: () => null, isSelectingClass: () => false, inputAvailable: () => true };
    const w = windowOf('<div></div>', { __opensaMp: api, Worker: class {}, requestAnimationFrame() {}, PerformanceObserver: class { observe() {} } });
    w.eval('(' + PG.installMeter.toString() + ')()');
    w.eval('(' + PG.subscribeLive.toString() + ')()');
    handlers.d({ ID: 19004, Style: 2, Title: 't', Body: 'b', FirstButton: 'x', SecondButton: 'y' });
    handlers.d(null);
    handlers.d({ ID: 19004, Style: 2, Title: 't', Body: 'b', FirstButton: 'x', SecondButton: 'y' });
    const st = run(w, PG.readState);
    assert.equal(st.dialogEventsTotal, 3, 'the same id shown twice still counts as two shows');
    assert.equal(st.inputAvailable, true);
  });
  maybe('probePoint names the button under the point', () => {
    const w = windowOf('<button data-rect="200,200,80,24">Teleport</button>');
    assert.equal(run(w, PG.probePoint, { x: 240, y: 212 }).insideButton, 'Teleport');
  });
});

describe('sound capture (RPC 16 SoundID ranking) cases', () => {
  maybe('subscribeLive ranks every PlayerPlaySound id by count, keeps firstSeenAt, and pageSample drains only the raw event log', () => {
    const handlers = {};
    const mp = { onWorldEvent() {}, onCamera() {}, onSpectate() {}, onTextdrawSelect() {}, onPlayerEffect() {}, onDialog() {}, onTextdraw() {}, onSound: (cb) => { handlers.s = cb; } };
    const w = windowOf('<div></div>', { __opensaMp: { mp }, Worker: class {}, requestAnimationFrame() {}, PerformanceObserver: class { observe() {} } });
    w.eval('(' + PG.installMeter.toString() + ')()');
    w.eval('(' + PG.subscribeLive.toString() + ')()');
    handlers.s({ SoundID: 1056, Position: { x: 0, y: 0, z: 0 } });
    handlers.s({ SoundID: 1058, Position: { x: 1.25, y: -2, z: 3 } });
    handlers.s({ SoundID: 1056, Position: { x: 0, y: 0, z: 0 } });
    handlers.s({ SoundID: 'bad', Position: null }); // not a number: ignored, not ranked
    const sample = run(w, PG.pageSample);
    assert.deepEqual(sample.soundTotals.map((r) => r.soundId).sort((a, b) => a - b), [1056, 1058]);
    const row = sample.soundTotals.find((r) => r.soundId === 1056);
    assert.equal(row.count, 2);
    assert.equal(typeof row.firstSeenAt, 'number');
    assert.deepEqual(sample.soundEvents.map((e) => [e.soundId, e.pos]), [[1056, [0, 0, 0]], [1058, [1.25, -2, 3]], [1056, [0, 0, 0]]]);
    const drained = run(w, PG.pageSample);
    assert.deepEqual(drained.soundEvents, [], 'the raw event log drains with the rest of the meter');
    assert.equal(drained.soundTotals.find((r) => r.soundId === 1056).count, 2, 'the ranking is cumulative and never drains');
  });
  maybe('a mock mp without onSound is skipped (older hook shape) and pageSample reports empty sound arrays', () => {
    const mp = { onWorldEvent() {}, onCamera() {}, onSpectate() {}, onTextdrawSelect() {}, onPlayerEffect() {}, onDialog() {}, onTextdraw() {} };
    const w = windowOf('<div></div>', { __opensaMp: { mp }, Worker: class {}, requestAnimationFrame() {}, PerformanceObserver: class { observe() {} } });
    w.eval('(' + PG.installMeter.toString() + ')()');
    w.eval('(' + PG.subscribeLive.toString() + ')()');
    const sample = run(w, PG.pageSample);
    assert.deepEqual(sample.soundEvents, []);
    assert.deepEqual(sample.soundTotals, []);
    assert.equal(sample.soundEventsDropped, 0);
  });
});

describe('raw textdraw capture positive cases', () => {
  maybe('the store keeps every RPC 134 field verbatim (selectable or not), applies setString, keeps show order', () => {
    const handlers = {};
    const mp = { onWorldEvent() {}, onCamera() {}, onSpectate() {}, onTextdrawSelect() {}, onPlayerEffect() {}, onDialog() {}, onTextdraw: (cb) => { handlers.td = cb; } };
    const w = windowOf('<div></div>', { __opensaMp: { mp }, Worker: class {}, requestAnimationFrame() {}, PerformanceObserver: class { observe() {} } });
    w.eval('(' + PG.installMeter.toString() + ')()');
    w.eval('(' + PG.subscribeLive.toString() + ')()');
    const panel = { PlayerTextDraw: false, TextDrawID: 2, UseBox: true, Alignment: 1, Proportional: true, LetterSize: { x: 0, y: 5 }, TextSize: { x: 550, y: 0 }, BoxColour: { r: 0, g: 0, b: 0, a: 100 }, Style: 1, Selectable: false, Position: { x: 75, y: 150 }, Text: '~n~  ' };
    const tile = { PlayerTextDraw: true, TextDrawID: 63, UseBox: false, Alignment: 0, Style: 5, Selectable: true, Model: 0, Zoom: 1, Position: { x: 100, y: 177.9 }, TextSize: { x: 60, y: 70 }, Rotation: { x: 0, y: 0, z: 0 }, Text: '' };
    handlers.td({ type: 'show', data: panel }); handlers.td({ type: 'show', data: tile });
    handlers.td({ type: 'setString', data: { PlayerTextDraw: false, TextDrawID: 2, Text: '~n~~n~' } });
    const read = run(w, PG.textdrawRawRead);
    assert.deepEqual(read.draws.map((d) => d.key), ['g2', 'p63']);
    assert.equal(read.draws[0].Text, '~n~~n~');
    assert.deepEqual(read.draws[0].TextSize, { x: 550, y: 0 });
    assert.equal(read.draws[0].Selectable, false, 'non-selectable draws are included');
    assert.deepEqual(read.draws[1].Position, { x: 100, y: 177.9 });
  });
  maybe('textdrawLayerDump lists boxes with rects, labels with text rects, frames and hits, plus the overlay root rect, without selection mode', () => {
    const root = '<div style="position: absolute; overflow: hidden; pointer-events: none; user-select: none" data-rect="0,0,1280,800">'
      + '<div style="background-color: rgba(0, 0, 0, 0.4); left: 146px; top: 264px; width: 958px; height: 169px" data-rect="146,264,958,169"></div>'
      + '<div style="left: 150px; top: 232px"><div style="font-size: 48px; white-space: pre" data-rect="150,232,121,48">Skins</div></div>'
      + '<div data-rect="200,317,120,125">Model 0</div>'
      + '<div data-textdraw-hit="p63" style="cursor: pointer" data-rect="200,317,120,125"></div></div>';
    const d = run(windowOf(root), PG.textdrawLayerDump);
    assert.equal(d.found, true);
    assert.deepEqual(d.layerRect, { x: 0, y: 0, width: 1280, height: 800 });
    assert.deepEqual(d.children.map((c) => c.kind), ['box', 'label', 'frame', 'hit']);
    assert.deepEqual(d.children[0].rect, { x: 146, y: 264, width: 958, height: 169 });
    assert.equal(d.children[0].style.height, '169px');
    assert.equal(d.children[1].text, 'Skins');
    assert.deepEqual(d.children[1].textRect, { x: 150, y: 232, width: 121, height: 48 });
    assert.equal(d.children[3].key, 'p63');
    assert.equal(d.childCount, 4);
  });
  maybe('textdrawGeometry now also reports the layer rect and the full box rects', () => {
    const html = '<div style="position: absolute" data-rect="0,0,1280,800"><div data-rect="300,40,60,20"></div><div data-textdraw-hit="g1" data-rect="300,40,60,20"></div></div>';
    const g = run(windowOf(html), PG.textdrawGeometry);
    assert.deepEqual(g.layer, { x: 0, y: 0, width: 1280, height: 800 });
    assert.deepEqual(g.boxes[0].rect, { x: 300, y: 40, width: 60, height: 20 });
  });
});

describe('page readers positive cases', () => {
  maybe('scoreboardRead reads the highlighted own row and real values', () => {
    const w = windowOf(board([{ id: 1, name: 'a', score: 4, ping: 90 }, { id: 2, name: 'me', score: 0, ping: 48, local: true }]));
    const read = run(w, PG.scoreboardRead, 2);
    assert.equal(read.rows, 2);
    assert.deepEqual({ id: read.own.id, ping: read.own.ping, name: read.own.name }, { id: '2', ping: '48', name: 'me' });
    assert.equal(run(w, PG.scoreboardRead, 2).ownBy, 'id');
    const fallback = run(w, PG.scoreboardRead, null);
    assert.equal(fallback.own.id, '2', 'falls back to the highlighted row');
    assert.equal(fallback.ownBy, 'highlight', 'and says so, so the verdict can refuse to trust it');
  });
  maybe('passwordFieldState reports the length of the focused password input inside the dialog', () => {
    const w = windowOf('<div style="max-height: 70%; min-width: 340px"><div>t</div><div></div><input id="i" type="password" value="abcd"></div>');
    w.document.getElementById('i').focus();
    const state = run(w, PG.passwordFieldState);
    assert.equal(state.focusedIsPassword, true);
    assert.equal(state.length, 4);
  });
  maybe('textdrawGeometry exposes the hit rect offset from its label (the /skins defect) and what a label click reaches', () => {
    const html = '<div data-testid="mp-chat-panel" data-rect="0,0,200,100"></div>'
      + '<div id="layer">'
      + '<div data-rect="300,40,60,20"></div>' // plain box, no text
      + '<div><div data-rect="310,120,40,12">Next</div></div>' // anchor > text label, drawn BELOW its hit box
      + '<div data-rect="400,200,80,80">Model 280</div>' // placeholder frame
      + '<div data-textdraw-hit="g12" data-rect="300,40,60,20"></div>'
      + '<div data-textdraw-hit="g13" data-rect="400,200,80,80"></div>'
      + '</div>';
    const w = windowOf(html, { __opensaMp: { mp: { textdrawSelectOf: () => ({ hoverColour: {} }) } }, __publicRunMeter: { tdInfo: { g12: { text: 'Next', style: 1, selectable: true }, g13: { text: 'Model 280', style: 5, selectable: true } } } });
    const g = run(w, PG.textdrawGeometry);
    assert.equal(g.selecting, true);
    assert.deepEqual(g.hits.map((h) => h.key), ['g12', 'g13']);
    assert.equal(g.boxes.length, 1);
    assert.deepEqual(g.labels.map((l) => l.text), ['Next']);
    assert.deepEqual(g.frames.map((f) => f.text), ['Model 280']);
    assert.equal(g.hits[0].info.text, 'Next');
    assert.equal(g.labels[0].centreReaches.hitKey, null, 'a click on the label centre reaches no hit box');
    assert.equal(g.hits[0].centreReaches.hitKey, 'g12');
    assert.equal(g.hits[1].info.style, 5);
  });
  maybe('probePoint names the covering UI when a hit box is under the chat panel', () => {
    const html = '<div data-testid="mp-chat-panel" data-rect="0,0,200,100"><span data-rect="10,10,50,10"></span></div><div data-textdraw-hit="g1" data-rect="20,20,30,30"></div>';
    const w = windowOf(html);
    // later siblings paint above: the test stub resolves the last matching element, so the hit box wins here
    assert.equal(run(w, PG.probePoint, { x: 25, y: 25 }).hitKey, 'g1');
    assert.equal(run(w, PG.probePoint, { x: 150, y: 90 }).insideTestid, 'mp-chat-panel');
  });
  maybe('dialogGeometry finds the panel, rows, selected row, buttons and the DOM text', () => {
    const html = '<div style="max-height: 70%; min-width: 340px" data-rect="100,100,400,300">'
      + '<div>Select Language / Выберите язык</div>'
      + '<div data-rect="100,140,400,200">'
      + '<div style="cursor: pointer; background-color: rgba(255,255,255,0.22)" data-rect="100,140,400,20">English</div>'
      + '<div style="cursor: pointer" data-rect="100,160,400,20">Русский</div></div>'
      + '<button data-rect="120,360,80,24">Select</button><button data-rect="220,360,80,24">Cancel</button></div>';
    const geo = run(windowOf(html), PG.dialogGeometry);
    assert.equal(geo.rows.length, 2);
    assert.deepEqual(geo.rows.map((r) => r.selected), [true, false]);
    assert.deepEqual(geo.buttons.map((b) => b.text), ['Select', 'Cancel']);
    assert.match(geo.domText, /Выберите язык/);
    assert.match(geo.domText, /Русский/);
  });
  maybe('weaponRead returns the wire id and the HUD label; chatState reports focus and capture button', () => {
    const html = '<div data-testid="weapon-icon"><canvas aria-label="Micro Uzi"></canvas></div><div data-testid="mp-chat-panel"><div class="sa-mp-chat-log"><div>one</div><div>two</div></div><input id="c"></div><button class="sa-capture">Click to play</button>';
    const w = windowOf(html, { __opensaMp: { localWire: () => ({ weapon: 28 }) } });
    assert.deepEqual(run(w, PG.weaponRead), { wire: 28, hud: 'Micro Uzi' });
    w.document.getElementById('c').focus();
    const chat = run(w, PG.chatState, 1);
    assert.equal(chat.chatFocused, true);
    assert.deepEqual(chat.lines, ['two']);
    assert.equal(chat.captureButtonVisible, true);
  });
});
