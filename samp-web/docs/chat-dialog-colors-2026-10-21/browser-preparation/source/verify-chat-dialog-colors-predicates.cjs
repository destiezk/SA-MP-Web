/** Offline assertions for a future native chat/dialog gate. No runtime/HTML setters. */
'use strict';
const assert = require('node:assert/strict');
const BASE = 'rgb(232, 232, 232)', RED = 'rgb(255, 0, 0)', GREEN = 'rgb(0, 255, 0)';
const DIM = 'rgba(255, 255, 255, 0.55)', CHAT_BASE = 'rgb(51, 102, 153)';
const RAW_INPUT = '{00FF00}<b>&~r~ {12345678}';
const CHAT = { color: 0x336699ff, text: '[cproof-chat] base {Ab12Ef}pink {00FF00}<b>&~r~ {12345678} {GG0000}' };
const PLAIN_CHAT = { color: 0x336699ff, text: '[cproof-plain] next' };
const BODY = 'plain {00FF00}green\n\tstill green {12345678}\n{FF0000}<b>&~r~ {GG0000}';
const LIST_BODY = '{FF0000}DM\tArena\n{00FF00}Race\tTrack {12345678}';
const TAB_BODY = '{112233}Name\tPrice\n{FF0000}MP5\t{00FF00}$500\nPistol {12345678}\t$100';
const ACCEPT = 'cp-accept', CANCEL = 'cp-cancel';
const span = (text, color) => ({ text, color });
function dialogSpec(style) {
  assert.ok(Number.isInteger(style) && style >= 0 && style <= 5);
  return { ID: 9800 + style, Style: style, Title: '{FF0000}cproof-caption', Body: style === 2 ? LIST_BODY : style >= 4 ? TAB_BODY : BODY,
    FirstButton: '{0000FF}' + ACCEPT, SecondButton: '{ABCDEF}' + CANCEL };
}
function responseSpec(style, response) {
  const list = style === 2 || style >= 4;
  return { id: 9800 + style, response, item: list ? 1 : -1,
    text: style === 1 || style === 3 ? RAW_INPUT : style === 2 ? 'Race\tTrack {12345678}' : style === 4 ? 'MP5' : style === 5 ? 'Pistol {12345678}' : '' };
}
function expectedDialog(style) {
  const common = { title: [span('cproof-caption', RED)], buttons: [[span(ACCEPT, 'rgb(0, 0, 255)')], [span(CANCEL, 'rgb(171, 205, 239)')]],
    inputType: style === 1 ? 'text' : style === 3 ? 'password' : null };
  if (style === 2) return { ...common, header: null, rows: [[span('DM\tArena', RED)], [span('Race\tTrack {12345678}', GREEN)]] };
  if (style >= 4) {
    const data = [[span('MP5', RED), span('\t', BASE), span('$500', GREEN)], [span('Pistol {12345678}\t$100', BASE)]];
    return { ...common, header: style === 5 ? [span('Name', 'rgb(17, 34, 51)'), span('\tPrice', DIM)] : null,
      rows: style === 4 ? [[span('Name', 'rgb(17, 34, 51)'), span('\tPrice', BASE)], ...data] : data };
  }
  return { ...common, header: null, rows: null, body: [span('plain ', BASE), span('green\n\tstill green {12345678}\n', GREEN), span('<b>&~r~ {GG0000}', RED)] };
}
function assertInput(witness) {
  assert.ok(witness?.inputAvailable === true && witness.hidden === false && witness.hasFocus === true,
    'Actual command/action requires visible focused available input');
}
function assertZone(zone, segments, label) {
  assert.ok(zone && zone.visible === true, label + ': concrete visible DOM required');
  assert.ok(zone.bounds && zone.bounds.width > 0 && zone.bounds.height > 0 && zone.inViewport, label + ': actual visible bounds required');
  assert.equal(zone.text, segments.map((row) => row.text).join(''), label + ': exact literal displayed text');
  assert.deepEqual(zone.segments, segments, label + ': actual computed colour segments');
}
function assertDialog(observed, style, inputText = '') {
  const expected = expectedDialog(style);
  assertInput(observed.input);
  assert.equal(observed.unexpectedElements, 0, 'Server text must not instantiate HTML elements');
  assertZone(observed.title, expected.title, 'caption');
  assert.equal(observed.buttons.length, 2);
  observed.buttons.forEach((button, index) => assertZone(button, expected.buttons[index], 'button ' + index));
  assert.equal(observed.inputField?.type ?? null, expected.inputType);
  if (expected.inputType) assert.equal(observed.inputField.value, inputText, 'Actual browser input must preserve exact raw user text');
  if (expected.rows) {
    assert.equal(observed.rows.length, expected.rows.length, 'Actual data row count excludes header only for style5');
    observed.rows.forEach((row, index) => { assertZone(row, expected.rows[index], 'row ' + index); assert.equal(row.whiteSpace, 'pre');
      assert.equal(row.backgroundColor, index === 1 ? 'rgba(255, 255, 255, 0.22)' : 'rgba(0, 0, 0, 0)', 'Actual highlighted selection must match native index1'); });
    if (expected.header) assertZone(observed.header, expected.header, 'header'); else assert.equal(observed.header, null);
  } else {
    assertZone(observed.body, expected.body, 'message body'); assert.equal(observed.body.whiteSpace, 'pre-wrap');
  }
}
function assertChats(observed) {
  assertInput(observed.input); assert.equal(observed.unexpectedElements, 0);
  assertZone(observed.coloured, [span('[cproof-chat] base ', CHAT_BASE), span('pink ', 'rgb(171, 18, 239)'), span('<b>&~r~ {12345678} {GG0000}', GREEN)], 'chat RGB/literals');
  assertZone(observed.plain, [span(PLAIN_CHAT.text, CHAT_BASE)], 'next chat base');
}
function nativeResponses(logs) {
  return logs.split(/\r?\n/).flatMap((line) => {
    const m = /\[cproof-response\] player=(\d+) id=(\d+) resp=([01]) item=(-?\d+) len=(\d+) text=(.*)$/.exec(line);
    return m ? [{ playerId: +m[1], id: +m[2], response: +m[3], item: +m[4], length: +m[5], text: m[6] }] : [];
  });
}
function nativeShows(logs) {
  return [...logs.matchAll(/\[cproof-show\] player=(\d+) style=([0-5]) id=(\d+)/g)]
    .map((m) => ({ playerId: +m[1], style: +m[2], id: +m[3] }));
}
function assertNativeResponse(rows, expected) {
  assert.equal(rows.length, 1, 'Exactly one native callback for this real interaction');
  const row = rows[0];
  for (const key of ['playerId', 'id', 'response', 'item', 'text']) assert.equal(row[key], expected[key], 'Native callback ' + key);
  assert.match(row.text, /^[\x20-\x7e\t]*$/, 'Fixture uses ASCII only; do not infer arbitrary Unicode native byte lengths');
  assert.equal(row.length, Buffer.byteLength(row.text, 'ascii'), 'Independent native strlen matches exact response bytes');
}
function assertReceipt(receipt, expected) {
  assert.ok(receipt && receipt.value, 'Actual passive incoming native RPC receipt required');
  for (const [key, value] of Object.entries(expected)) assert.equal(receipt.value[key], value, 'Incoming native RPC field ' + key);
}
function assertTrustedAction(events, { style, response, mouse }) {
  assert.ok(events.length > 0 && events.every((event) => event.trusted === true), 'Relevant actual keyboard/mouse/input events must be trusted');
  events.forEach(assertInput);
  if (style === 2 || style >= 4) assert.ok(events.some((event) => event.type === 'keydown' && event.key === 'ArrowDown'), 'Actual row navigation required');
  if (style === 1 || style === 3) assert.ok(events.some((event) => event.type === 'input'), 'Actual raw typing input event required');
  if (mouse) assert.ok(events.some((event) => event.type === 'click' && event.buttonText === (response ? ACCEPT : CANCEL)), 'Actual submit button click required');
  else assert.ok(events.some((event) => event.type === 'keydown' && event.key === (response ? 'Enter' : 'Escape')), 'Actual Enter/Escape submit required');
}
function assertCandidate(hashes, manifest) {
  assert.equal(manifest.files.length, 9, 'Review the frozen nine-file candidate before changing this gate');
  for (const entry of manifest.files) assert.equal(hashes['opensa-main/' + entry.path], entry.candidateSha256, 'Integrate/review candidate before launch: ' + entry.path);
}
function assertFixture(text) {
  for (const literal of ['/cproof', '9800', '[cproof-chat] player=%d count=2', '[cproof-show] player=%d style=%d id=%d',
    '[cproof-response] player=%d id=%d resp=%d item=%d len=%d text=%s'])
    assert.ok(text.includes(literal), 'Future additive native fixture missing (no browser launched): ' + literal);
}
module.exports = { ACCEPT, CANCEL, CHAT, PLAIN_CHAT, RAW_INPUT, assertCandidate, assertChats, assertDialog, assertFixture, assertInput,
  assertNativeResponse, assertReceipt, assertTrustedAction, assertZone, dialogSpec, expectedDialog, nativeResponses, nativeShows, responseSpec };
