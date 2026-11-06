/** Predicate fixtures only; no browser/server/socket or claim of native acceptance. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ACCEPT, CHAT, PLAIN_CHAT, RAW_INPUT, assertCandidate, assertChats, assertDialog, assertFixture, assertInput,
  assertNativeResponse, assertReceipt, assertTrustedAction, dialogSpec, expectedDialog, nativeResponses, nativeShows, responseSpec } = require('./verify-chat-dialog-colors-predicates.cjs');
const copy = (value) => JSON.parse(JSON.stringify(value));
const input = () => ({ inputAvailable: true, hidden: false, hasFocus: true });
const action = (value) => ({ ...input(), trusted: true, ...value });
function zone(segments, extra = {}) {
  return { text: segments.map((row) => row.text).join(''), segments: copy(segments), visible: true, inViewport: true,
    bounds: { left: 10, top: 10, width: 200, height: 25 }, whiteSpace: 'pre', ...extra };
}
function observedDialog(style) {
  const wanted = expectedDialog(style);
  return { input: input(), unexpectedElements: 0, title: zone(wanted.title), buttons: wanted.buttons.map((row) => zone(row)),
    inputField: wanted.inputType ? { type: wanted.inputType, value: RAW_INPUT } : null,
    rows: wanted.rows ? wanted.rows.map((row, index) => zone(row, { backgroundColor: index === 1 ? 'rgba(255, 255, 255, 0.22)' : 'rgba(0, 0, 0, 0)' })) : [],
    header: wanted.header ? zone(wanted.header) : null, body: wanted.body ? zone(wanted.body, { whiteSpace: 'pre-wrap' }) : null };
}
function nativeLine(style, response, extra = {}) {
  const row = { playerId: 7, ...responseSpec(style, response), ...extra };
  return '[2026-10-21T19:01:00+00:00] [Info] [cproof-response] player=' + row.playerId + ' id=' + row.id + ' resp=' + row.response +
    ' item=' + row.item + ' len=' + (extra.length ?? Buffer.byteLength(row.text, 'ascii')) + ' text=' + row.text;
}
function chatObservation() {
  return { input: input(), unexpectedElements: 0,
    coloured: zone([{ text: '[cproof-chat] base ', color: 'rgb(51, 102, 153)' }, { text: 'pink ', color: 'rgb(171, 18, 239)' },
      { text: '<b>&~r~ {12345678} {GG0000}', color: 'rgb(0, 255, 0)' }]),
    plain: zone([{ text: PLAIN_CHAT.text, color: 'rgb(51, 102, 153)' }]) };
}
test('negative cases', async (t) => {
  await t.test('rejects unavailable, hidden and unfocused actions independently', () => {
    for (const bad of [{ inputAvailable: false }, { hidden: true }, { hasFocus: false }]) assert.throws(() => assertInput({ ...input(), ...bad }));
  });
  await t.test('rejects removed literal alpha/GTA/HTML text even with correct overall green colour', () => {
    const row = chatObservation(); row.coloured.text = '[cproof-chat] base pink &';
    assert.throws(() => assertChats(row), /exact literal displayed text/);
  });
  await t.test('rejects actual injected HTML nodes and hidden/offscreen/zero-size DOM', () => {
    for (const change of [
      (row) => { row.unexpectedElements = 1; },
      (row) => { row.coloured.visible = false; },
      (row) => { row.coloured.inViewport = false; },
      (row) => { row.coloured.bounds.height = 0; },
    ]) { const row = chatObservation(); change(row); assert.throws(() => assertChats(row)); }
  });
  await t.test('rejects chat colour leaking into a later message', () => {
    const row = chatObservation(); row.plain.segments[0].color = 'rgb(0, 255, 0)';
    assert.throws(() => assertChats(row), /actual computed colour/);
  });
  await t.test('rejects tablist colour retained into a new column and dim header reset to body white', () => {
    const row = observedDialog(5); row.rows[0].segments[1].color = 'rgb(255, 0, 0)';
    assert.throws(() => assertDialog(row, 5), /actual computed colour/);
    const header = observedDialog(5); header.header.segments[1].color = 'rgb(232, 232, 232)';
    assert.throws(() => assertDialog(header, 5), /actual computed colour/);
  });
  await t.test('rejects wrong visible selection, unmasked password and modified raw input', () => {
    const selected = observedDialog(4); selected.rows[0].backgroundColor = 'rgba(255, 255, 255, 0.22)';
    assert.throws(() => assertDialog(selected, 4), /highlighted selection/);
    const password = observedDialog(3); password.inputField.type = 'text'; assert.throws(() => assertDialog(password, 3, RAW_INPUT));
    const inputRow = observedDialog(1); inputRow.inputField.value = '<b>&~r~ {12345678}'; assert.throws(() => assertDialog(inputRow, 1, RAW_INPUT), /raw user text/);
  });
  await t.test('rejects duplicate callbacks, wrong player/id/header index and raw all-column tablist responses', () => {
    const expected = { playerId: 7, ...responseSpec(4, 1) }, normal = nativeResponses(nativeLine(4, 1));
    assert.throws(() => assertNativeResponse([...normal, ...normal], expected), /Exactly one/);
    for (const extra of [{ playerId: 8 }, { id: 9805 }, { item: 2 }, { text: 'MP5\t$500' }])
      assert.throws(() => assertNativeResponse(nativeResponses(nativeLine(4, 1, extra)), expected));
  });
  await t.test('rejects stripping eight-digit literal tags and typed brace colours from native response text', () => {
    assert.throws(() => assertNativeResponse(nativeResponses(nativeLine(5, 0, { text: 'Pistol ' })), { playerId: 7, ...responseSpec(5, 0) }));
    assert.throws(() => assertNativeResponse(nativeResponses(nativeLine(3, 1, { text: '<b>&~r~ {12345678}' })), { playerId: 7, ...responseSpec(3, 1) }));
  });
  await t.test('rejects incorrect native strlen and a missing/unrelated incoming RPC receipt', () => {
    assert.throws(() => assertNativeResponse(nativeResponses(nativeLine(2, 1, { length: 99 })), { playerId: 7, ...responseSpec(2, 1) }), /strlen/);
    assert.throws(() => assertReceipt(null, CHAT), /passive incoming/);
    assert.throws(() => assertReceipt({ value: { ...dialogSpec(4), Body: 'local replacement' } }, dialogSpec(4)), /RPC field Body/);
  });
  await t.test('rejects synthetic submit, missing row navigation and missing raw typing', () => {
    assert.throws(() => assertTrustedAction([action({ type: 'click', buttonText: ACCEPT, trusted: false })], { style: 0, response: 1, mouse: true }), /trusted/);
    assert.throws(() => assertTrustedAction([action({ type: 'keydown', key: 'Enter', trusted: true })], { style: 2, response: 1, mouse: false }), /navigation/);
    assert.throws(() => assertTrustedAction([action({ type: 'keydown', key: 'Enter', trusted: true })], { style: 1, response: 1, mouse: false }), /typing/);
  });
  await t.test('rejects input becoming unavailable at the actual submit event', () => {
    assert.throws(() => assertTrustedAction([action({ type: 'keydown', key: 'Enter', inputAvailable: false })], { style: 0, response: 1, mouse: false }), /visible focused available/);
  });
  await t.test('fails prelaunch for absent fixture markers or any unintegrated candidate file', () => {
    assert.throws(() => assertFixture('ShowPlayerDialog /dlg /dlgi'), /Future additive native fixture missing/);
    const manifest = { files: Array.from({ length: 9 }, (_, i) => ({ path: 'f' + i, candidateSha256: 'sha' + i })) };
    const hashes = Object.fromEntries(manifest.files.map((row) => ['opensa-main/' + row.path, row.candidateSha256]));
    hashes['opensa-main/f5'] = 'old'; assert.throws(() => assertCandidate(hashes, manifest), /Integrate\/review/);
  });
});
test('positive cases', async (t) => {
  await t.test('checks all six style DOM contracts and exact accepted/cancelled native responses', () => {
    for (let style = 0; style <= 5; style++) {
      assertDialog(observedDialog(style), style, style === 1 || style === 3 ? RAW_INPUT : '');
      for (const response of [1, 0]) assertNativeResponse(nativeResponses(nativeLine(style, response)), { playerId: 7, ...responseSpec(style, response) });
    }
  });
  await t.test('preserves raw real-tab native text, zero-length MSGBOX text and Docker log prefixes', () => {
    const rows = nativeResponses(nativeLine(2, 0) + '\nnoise\n' + nativeLine(0, 1) + '\n');
    assert.equal(rows[0].text, 'Race\tTrack {12345678}'); assert.equal(rows[1].text, ''); assert.equal(rows[1].length, 0);
    assert.deepEqual(nativeShows('[Info] [cproof-show] player=7 style=5 id=9805'), [{ playerId: 7, style: 5, id: 9805 }]);
  });
  await t.test('accepts exact native RPC fields and independent chat DOM segments', () => {
    assertChats(chatObservation()); assertReceipt({ value: { ...CHAT } }, CHAT);
    assertReceipt({ value: dialogSpec(5) }, dialogSpec(5));
  });
  await t.test('accepts trusted keyboard/mouse, actual row navigation and actual typing witnesses', () => {
    assertTrustedAction([action({ type: 'keydown', key: 'ArrowDown', trusted: true }), action({ type: 'click', buttonText: ACCEPT, trusted: true })], { style: 4, response: 1, mouse: true });
    assertTrustedAction([action({ type: 'input', trusted: true }), action({ type: 'keydown', key: 'Escape', trusted: true })], { style: 3, response: 0, mouse: false });
  });
  await t.test('accepts a fully matched nine-file candidate and all explicit fixture markers', () => {
    const manifest = { files: Array.from({ length: 9 }, (_, i) => ({ path: 'f' + i, candidateSha256: 'sha' + i })) };
    assertCandidate(Object.fromEntries(manifest.files.map((row) => ['opensa-main/' + row.path, row.candidateSha256])), manifest);
    assertFixture('/cproof 9800 [cproof-chat] player=%d count=2 [cproof-show] player=%d style=%d id=%d [cproof-response] player=%d id=%d resp=%d item=%d len=%d text=%s');
  });
});
