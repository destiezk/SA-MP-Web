/** Pure predicates for the public-run harness (verify-public-run-browser.cjs). 2026-10-23.
 *
 * No browser, no network, no fs. Each function turns raw observations (read from existing read-only hooks
 * and the DOM by the harness) into a verdict that the run report prints. A verdict is an AUTOMATIC
 * pre-check: every visual item additionally requires an inspected screenshot (the report says so).
 */
'use strict';

// ----------------------------------------------------------------------------- numbers

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const round = (v, digits = 2) => (finite(v) ? Math.round(v * 10 ** digits) / 10 ** digits : v);

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function stats(values) {
  const f = values.filter(finite);
  if (f.length === 0) return { count: 0, min: null, p50: null, p95: null, p99: null, max: null, mean: null };
  const s = f.slice().sort((a, b) => a - b);
  return { count: s.length, min: s[0], p50: percentile(s, 50), p95: percentile(s, 95), p99: percentile(s, 99), max: s[s.length - 1], mean: s.reduce((a, b) => a + b, 0) / s.length };
}

function slopePerMinute(points) {
  const rows = points.filter((p) => finite(p.x) && finite(p.y));
  if (rows.length < 3) return null;
  const mx = rows.reduce((a, p) => a + p.x, 0) / rows.length;
  const my = rows.reduce((a, p) => a + p.y, 0) / rows.length;
  let num = 0, den = 0;
  for (const p of rows) { num += (p.x - mx) * (p.y - my); den += (p.x - mx) ** 2; }
  return den === 0 ? null : (num / den) * 60;
}

function distance3(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3 || b.length < 3) return null;
  const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  return Number.isFinite(d) ? d : null;
}

// ----------------------------------------------------------------------------- (1) camera / first spawn

/**
 * Flag runs where the camera-to-player distance stays above `thresholdM` for MORE than `minDurationS`
 * (strictly; observed span = last minus first sample time plus one sampling interval). `samples`: [{ tMs, dist, script? }] in time order.
 * An unknown distance (null/NaN) ends a run. Samples before `fromMs` (the spawn) are ignored.
 */
function cameraFarEpisodes(samples, { thresholdM = 200, minDurationS = 2, fromMs = -Infinity, sampleIntervalMs = 1000 } = {}) {
  const episodes = [];
  let run = null;
  // each sample stands for one sampling interval, so n consecutive far samples observed n intervals (3 samples at 1 Hz = 3 s)
  const close = () => {
    if (run && run.endMs - run.startMs + sampleIntervalMs > minDurationS * 1000) episodes.push({ ...run, durationS: round((run.endMs - run.startMs + sampleIntervalMs) / 1000, 2) });
    run = null;
  };
  for (const s of samples) {
    if (!finite(s.tMs) || s.tMs < fromMs) continue;
    if (finite(s.dist) && s.dist > thresholdM) {
      if (!run) run = { startMs: s.tMs, endMs: s.tMs, maxDistM: s.dist, samples: 0, scriptSeen: false };
      run.endMs = s.tMs; run.maxDistM = Math.max(run.maxDistM, s.dist); run.samples++; run.scriptSeen = run.scriptSeen || s.script === true;
    } else close();
  }
  close();
  return episodes;
}

/**
 * First-spawn verdict: world is considered visible only when the camera was observed near the player for
 * the whole watch window and no far episode overlaps it. `unknown` when too few samples exist (never a pass).
 */
function firstSpawnWorldVerdict(samples, { spawnAtMs, watchS = 30, thresholdM = 200, minDurationS = 2, minSamples = 5, minCoverage = 0.8 }) {
  if (!finite(spawnAtMs)) return { status: 'unknown', reason: 'no spawn timestamp' };
  const end = spawnAtMs + watchS * 1000;
  const window = samples.filter((s) => finite(s.tMs) && s.tMs >= spawnAtMs && s.tMs <= end);
  const known = window.filter((s) => finite(s.dist));
  const needed = Math.max(minSamples, Math.ceil(minCoverage * watchS));
  if (known.length < needed) return { status: 'unknown', reason: 'only ' + known.length + ' camera-distance samples in the first ' + watchS + ' s after spawn (need ' + needed + ', ' + Math.round(minCoverage * 100) + '% coverage)' };
  const episodes = cameraFarEpisodes(window, { thresholdM, minDurationS, fromMs: spawnAtMs });
  if (episodes.length > 0) return { status: 'fail', reason: 'camera stayed > ' + thresholdM + ' m from the player for ' + episodes[0].durationS + ' s after spawn (max ' + round(episodes[0].maxDistM, 1) + ' m)', episodes };
  return { status: 'pass', reason: 'camera within ' + thresholdM + ' m of the player for the first ' + watchS + ' s after spawn (' + known.length + ' samples)', episodes: [] };
}

/** One-line description of a camera/spectate event for run.log. */
function describeCameraEvent(e) {
  const data = e && e.data !== undefined ? JSON.stringify(e.data) : '';
  return (e && e.kind ? e.kind : 'camera') + ':' + (e && e.type) + (data ? ' ' + data.slice(0, 160) : '');
}

// ----------------------------------------------------------------------------- (2) scoreboard ping

/** Parse a displayed or hooked ping. '-' / '' / null -> null. */
function parsePing(value) {
  if (finite(value)) return value;
  const s = String(value ?? '').trim();
  return /^\d+$/.test(s) ? Number(s) : null;
}

const PING_SENTINEL = 65535;

/** A real ping is an integer 1..5000 ms. 65535 (RakNet initial value), 0 (NPC value), '-' and null are not real. */
function classifyPing(value) {
  const ping = parsePing(value);
  if (ping === null) return 'none';
  if (ping >= PING_SENTINEL) return 'sentinel';
  if (ping === 0) return 'zero';
  if (ping > 5000) return 'implausible';
  return 'real';
}

/**
 * Class of the own-row DOM reading. The scoreboard panel prints '-' for every unknown ping (null, 65535,
 * negative, non-finite), so the DOM can no longer show the 65535 sentinel. When the table was readable
 * (`dom` is a string, e.g. '-') and shows a dash while the players() hook, which exposes the raw numeric
 * ping, reports 65535, the reading is the sentinel. An unreadable table (`dom` null) infers nothing.
 */
function domPingClass(o) {
  const dom = classifyPing(o.dom);
  const readable = o.dom !== null && o.dom !== undefined;
  return dom === 'none' && readable && classifyPing(o.hook) === 'sentinel' ? 'sentinel' : dom;
}

/**
 * `observations`: [{ tMs, hook, dom }] own-row ping from the existing hook (players()) and from the
 * scoreboard table, during a Tab hold. Pass needs >= 2 real DOM readings, none of them the sentinel
 * (read from the hook when the DOM shows a dash, see domPingClass) or a dash AFTER the first real one,
 * and the hook agreeing with the DOM in the last paired reading.
 */
function pingVerdict(observations, { minReal = 2, nick = null } = {}) {
  const dom = observations.map((o) => ({ ...o, domClass: domPingClass(o), hookClass: classifyPing(o.hook) }));
  const real = dom.filter((o) => o.domClass === 'real');
  const sentinels = dom.filter((o) => o.domClass === 'sentinel');
  const domReadable = dom.filter((o) => o.dom !== null && o.dom !== undefined);
  if (domReadable.length === 0) return { status: 'unknown', reason: 'scoreboard table never readable (Tab hold did not show it, or the local row was not found)' };
  if (sentinels.length > 0 && real.length === 0) return { status: 'fail', reason: 'own ping is the 65535 sentinel in ' + sentinels.length + ' reading(s), never a real value (server never got a usable pong)' };
  if (real.length < minReal) return { status: 'fail', reason: 'only ' + real.length + ' real own-ping reading(s) (classes: ' + [...new Set(dom.map((o) => o.domClass))].join(',') + ')' };
  const firstReal = dom.findIndex((o) => o.domClass === 'real');
  const after = dom.slice(firstReal);
  if (after.some((o) => o.domClass === 'sentinel')) return { status: 'fail', reason: 'own ping regressed to 65535 after a real value' };
  // A readable dash after a real value: the panel shows '-' for null / 65535 alike, so the ping went back to unknown.
  if (after.some((o) => o.domClass === 'none' && o.dom !== null && o.dom !== undefined)) return { status: 'fail', reason: 'own ping regressed to unknown (-) after a real value' };
  if (nick !== null) { const wrong = real.find((o) => o.ownName && o.ownName !== nick); if (wrong) return { status: 'fail', reason: 'scoreboard own row is "' + wrong.ownName + '", expected "' + nick + '"' }; }
  const paired = dom.filter((o) => o.domClass === 'real' && o.hookClass === 'real');
  const disagree = paired.filter((o) => parsePing(o.hook) !== parsePing(o.dom));
  if (disagree.length > 0) return { status: 'fail', reason: 'scoreboard DOM (' + disagree[0].dom + ') disagrees with the players() hook (' + disagree[0].hook + ')' };
  const values = [...new Set(real.map((o) => parsePing(o.dom)))];
  if (paired.length < minReal) return { status: 'partial', reason: 'DOM shows ' + real.length + ' real own-ping readings (' + values.slice(0, 6).join('/') + ' ms) but the players() hook confirmed only ' + paired.length + ' (need ' + minReal + '): DOM alone is not enough', realValues: values };
  if (real.some((o) => o.ownBy !== undefined && o.ownBy !== 'id')) return { status: 'partial', reason: 'own row was found by highlight, not by player id: another row may have been read', realValues: values };
  return { status: 'pass', reason: real.length + ' real own-ping readings confirmed by the hook, values ' + values.slice(0, 6).join('/') + ' ms', realValues: values };
}

// ----------------------------------------------------------------------------- (3) textdraw hit-box alignment

const rectCenter = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const contains = (r, p) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
function overlapArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Compare each drawn label (text rect) with the clickable hit rects. `hits`: [{ key, rect }], `labels`:
 * [{ text, rect }] (viewport px). For every label: which hit contains the label centre (a click on the
 * label would land there), and the offset from the label centre to the nearest hit centre. A label with
 * no hit under its centre but a hit elsewhere is the "hit-box offset" defect (the RevolutionX /skins
 * Close/Prev/Next case). Hits that no label touches are listed (model tiles are legitimately label-less).
 */
function alignTextdraws(hits, labels) {
  const rows = labels.map((label) => {
    const c = rectCenter(label.rect);
    const under = hits.filter((h) => contains(h.rect, c));
    const nearest = hits.length === 0 ? null : hits.map((h) => {
      const hc = rectCenter(h.rect);
      return { key: h.key, dx: round(hc.x - c.x, 1), dy: round(hc.y - c.y, 1), distance: round(Math.hypot(hc.x - c.x, hc.y - c.y), 1), overlap: round(overlapArea(h.rect, label.rect), 1) };
    }).sort((a, b) => a.distance - b.distance)[0];
    const state = under.length > 0 ? 'centre-in-hit' : nearest && nearest.overlap > 0 ? 'partial-overlap-only' : nearest ? 'offset' : 'no-hits';
    return { text: label.text, center: { x: round(c.x, 1), y: round(c.y, 1) }, hitKeysUnderCentre: under.map((h) => h.key), nearest, state };
  });
  const offset = rows.filter((r) => r.state === 'offset' || r.state === 'partial-overlap-only');
  const labelled = new Set(rows.flatMap((r) => r.hitKeysUnderCentre));
  return {
    labels: rows,
    offsetLabels: offset.map((r) => r.text),
    unlabelledHits: hits.filter((h) => !labelled.has(h.key)).map((h) => h.key),
    // no labels means the offset test never ran: that is not 'aligned'
    status: hits.length === 0 ? 'no-hits' : labels.length === 0 ? 'no-labels' : offset.length > 0 ? 'offset-defect' : 'aligned',
  };
}

const normLabel = (t) => String(t ?? '').replace(/~[a-z]~/gi, '').replace(/\{[0-9a-fA-F]{6}\}/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Alignment of each SELECTABLE textdraw's own label with its own hit rect. `hits`: [{ key, rect, info: { text } }]
 * (info from the onTextdraw subscription), `labels`: [{ text, rect }] drawn text in the same layer. Only labels
 * whose text equals a hit's own textdraw text are compared (chat lines, watermarks, titles and page counters in the
 * same layer are ignored, they have no hit box of their own); hits with empty text (model tiles) have no label.
 * 'no-own-labels' means nothing could be compared and is never 'aligned'.
 */
/** A sprite textdraw (style 4) whose text is a `txd:texture` name: it draws a texture, not a label, so there is no label to align. */
function isSpriteHit(hit) {
  return Boolean(hit && hit.info && hit.info.style === 4 && /^[^:\s]+:[^:\s]+$/.test(String(hit.info.text || '').trim()));
}

/**
 * The first selectable-textdraw hit whose own text contains `substring` (case-insensitive, after the same
 * colour-code and whitespace normalization the alignment uses), or null. This is `--textdraw-click`'s matcher:
 * the Valrise spawn flow needs a real click on the server's own "SPAWN CHARACTER" textdraw.
 */
function pickTextdrawHit(hits, substring) {
  const want = normLabel(substring);
  if (want === '') return null;
  return (Array.isArray(hits) ? hits : []).find((h) => normLabel(h && h.info && h.info.text).includes(want)) || null;
}

/** The raw textdraw-space rectangle of a textdraw's own drawn quad/letter area: `position` (anchor point) and `textSize`. Null when the fields are missing or not finite. */
function rawTextdrawQuad(draw) {
  const p = draw && draw.position, s = draw && draw.textSize;
  return p && s && finite(p.x) && finite(p.y) && finite(s.x) && finite(s.y) ? { x: p.x, y: p.y, width: s.x, height: s.y } : null;
}

/**
 * Which sprite textdraw hit is the page-advance ("Next") button, and what to click. SA-MP servers build
 * sprite buttons from a selectable style-4 txd:texture QUAD with a separate NON-selectable label textdraw
 * drawn on top of it (Stunt Earth /skins 2026-11-01: 'Next' over `ld_plan:tvbase`). The label itself has
 * no hit box (or a huge degenerate one), so the click must land on the sprite quad's own rectangle centre,
 * never on label geometry; and the bare "rightmost sprite" pick lands on whatever decoration sits
 * rightmost (there: the LD_POOL:ball scrollbar knob), which the server ignores. So: a selectable
 * own-label hit matching the next-label regex wins first (a label button that owns a hit box — clicked on
 * its own rect centre like the label branch); then a next-label draw whose raw position point lies inside
 * a sprite's own raw position/textSize rect (labels and sprites share the raw space, so the match needs no
 * scaling), rightmost sprite first (Prev/Next come in left/right pairs); otherwise the old rightmost
 * sprite heuristic stays, labelled as a guess.
 * `hits`: [{ key, rect, info }] DOM geometry; `draws`: normalized raw textdraws (normalizeRawTextdraw
 * shape, keyed like the hits); `nextLabelRe`: RegExp over the normalized (colour-free) label text.
 * Returns { hit, via: 'own-label-hit' | 'label-over-sprite' | 'rightmost', label } or null without sprite hits.
 */
function pickSpriteButton(hits, draws, nextLabelRe) {
  const all = Array.isArray(hits) ? hits : [];
  const sprites = all.filter(isSpriteHit);
  if (sprites.length === 0) return null;
  const byKey = new Map((Array.isArray(draws) ? draws : []).filter(Boolean).map((d) => [d.key, d]));
  const byCentreX = (h) => h.rect.x + h.rect.width / 2;
  const rightmostFirst = all.slice().sort((a, b) => byCentreX(b) - byCentreX(a));
  if (nextLabelRe) {
    const ownLabel = rightmostFirst.find((h) => !isSpriteHit(h) && h.info && h.info.selectable !== false && nextLabelRe.test(normLabel(h.info.text)));
    if (ownLabel) return { hit: ownLabel, via: 'own-label-hit', label: normLabel(ownLabel.info.text) };
  }
  for (const hit of sprites.slice().sort((a, b) => byCentreX(b) - byCentreX(a))) {
    const quad = rawTextdrawQuad(byKey.get(hit.key));
    if (!quad || !nextLabelRe) continue;
    for (const draw of byKey.values()) {
      if (!draw || draw === byKey.get(hit.key) || draw.selectable === true) continue;
      const text = normLabel(typeof draw.rawText === 'string' ? draw.rawText : draw.text && draw.text.view);
      const p = draw.position;
      if (text === '' || !nextLabelRe.test(text) || !p || !contains(quad, p)) continue;
      return { hit, via: 'label-over-sprite', label: text };
    }
  }
  return { hit: sprites.slice().sort((a, b) => byCentreX(b) - byCentreX(a))[0], via: 'rightmost', label: null };
}

/** Prefer a matching selectable quad over its separate label; otherwise keep the text path. */
function selectNextTextdraw(labels, spritePick, nextLabelRe) {
  if (spritePick && spritePick.via === 'label-over-sprite') return { kind: 'sprite', pick: spritePick };
  const label = (Array.isArray(labels) ? labels : []).find((row) => nextLabelRe.test(row.text));
  if (label) return { kind: 'label', label };
  return spritePick ? { kind: 'sprite', pick: spritePick } : null;
}

function alignOwnLabels(hits, labels) {
  const pairs = [];
  const skippedSprites = hits.filter(isSpriteHit).map((h) => h.key);
  const textHits = hits.filter((h) => h.info && normLabel(h.info.text) !== '' && !isSpriteHit(h));
  for (const hit of textHits) {
    const text = normLabel(hit.info.text);
    const candidates = labels.filter((l) => normLabel(l.text) === text);
    const hc = rectCenter(hit.rect);
    if (candidates.length === 0) { pairs.push({ key: hit.key, text: hit.info.text, state: 'no-label' }); continue; }
    const label = candidates.map((l) => ({ l, d: Math.hypot(rectCenter(l.rect).x - hc.x, rectCenter(l.rect).y - hc.y) })).sort((a, b) => a.d - b.d)[0].l;
    const c = rectCenter(label.rect);
    const overlap = overlapArea(hit.rect, label.rect);
    pairs.push({ key: hit.key, text: hit.info.text, state: contains(hit.rect, c) ? 'centre-in-hit' : overlap > 0 ? 'partial-overlap-only' : 'offset', dx: round(hc.x - c.x, 1), dy: round(hc.y - c.y, 1), overlap: round(overlap, 1) });
  }
  const compared = pairs.filter((p) => p.state !== 'no-label');
  const bad = compared.filter((p) => p.state !== 'centre-in-hit');
  return {
    pairs, skippedSprites, offsetLabels: bad.map((p) => p.text), unlabelledHits: hits.filter((h) => !(h.info && normLabel(h.info.text) !== '') || isSpriteHit(h)).map((h) => h.key),
    ignoredLabels: labels.length - compared.length,
    status: hits.length === 0 ? 'no-hits' : compared.length === 0 ? (skippedSprites.length > 0 ? 'sprites-only' : 'no-own-labels') : bad.length > 0 ? 'offset-defect' : 'aligned',
  };
}

// ----------------------------------------------------------------------------- (4) weapon cycle

/**
 * `taps`: [{ code: 'KeyE'|'KeyQ', weapon }] settled weapon id after each tap, `start` the id before the first.
 * Pass: every tap changed the weapon, and fists (id 0) were visited at least once. A one-weapon player
 * (no change ever) is 'unknown', not a pass.
 */
const UNARMED_HUD = /^\s*(?:unarmed|fists?|none|no weapon)\s*$/i;

function weaponCycleVerdict(taps, start, { everNonZero, hudNames, grantEventSeen } = {}) {
  // armed id 0 on every tap: `n/a` only when the HUD weapon icon AGREES (it showed no weapon) and no weapon grant event was seen. A getter that
  // regressed to 0 on a server that does grant weapons (the HUD shows a pistol, or a grant event arrived) is a failure, not "nothing to cycle".
  if (start === 0 && taps.length > 0 && taps.every((t) => t.weapon === 0)) {
    const hud = (hudNames || []).filter((n) => typeof n === 'string' && n.trim() !== '');
    const armedHud = hud.filter((n) => !UNARMED_HUD.test(n));
    if (armedHud.length > 0) return { status: 'fail', reason: 'the armed-weapon getter reads 0 for every tap but the HUD weapon icon shows ' + [...new Set(armedHud)].join(', ') + ': getter and HUD disagree' };
    if (grantEventSeen === true) return { status: 'fail', reason: 'a weapon grant event was seen but the armed weapon id never left 0 (getter regression?)' };
    if (everNonZero === false && grantEventSeen === false && hud.length > 0) return { status: 'n/a', reason: 'no weapon granted: the armed weapon id stayed 0 for the whole run, the HUD icon showed ' + [...new Set(hud)].join('/') + ' throughout and no weapon grant event was seen, so there is nothing to cycle' };
  }
  if (!finite(start)) return { status: 'partial', reason: 'weapon before the first tap was unreadable (' + String(start) + '): cannot grade the cycle' };
  const unreadable = taps.map((t, i) => (finite(t.weapon) ? null : i + 1)).filter((v) => v !== null);
  if (taps.length === 0 || unreadable.length === taps.length) return { status: 'unknown', reason: 'no weapon id could be read after any tap' };
  if (unreadable.length > 0) return { status: 'partial', reason: 'weapon id unreadable after tap(s) ' + unreadable.join(','), unreadableTaps: unreadable };
  const ids = taps.map((t) => t.weapon);
  const sequence = [start, ...ids];
  const changes = sequence.slice(1).map((id, i) => id !== sequence[i]);
  if (!changes.some(Boolean)) return { status: 'unknown', reason: 'weapon never changed (only ' + sequence[0] + '): player may hold a single weapon', sequence };
  const visitedFists = ids.includes(0);
  const stuck = changes.map((c, i) => (c ? null : i + 1)).filter((v) => v !== null);
  if (!visitedFists) return { status: 'fail', reason: 'fists (weapon 0) were never visited; sequence ' + sequence.join(' > '), sequence, stuckTaps: stuck };
  if (stuck.length > 0) return { status: 'fail', reason: 'tap(s) ' + stuck.join(',') + ' did not change the weapon; sequence ' + sequence.join(' > '), sequence, stuckTaps: stuck };
  return { status: 'pass', reason: 'fists visited; sequence ' + sequence.join(' > '), sequence, stuckTaps: [] };
}

// ----------------------------------------------------------------------------- (5) Cyrillic + Latin text

const COLOR_CODE = /\{[0-9a-fA-F]{6}\}/g;
const stripColorCodes = (text) => String(text ?? '').replace(COLOR_CODE, '');

/** Count scripts and detect the usual mojibake signatures (UTF-8 read as Latin-1, CP1251 read as Latin-1, U+FFFD). */
function classifyText(text) {
  const s = String(text ?? '');
  const cyrillic = (s.match(/[Ѐ-ӿ]/g) || []).length;
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  const latin1Supplement = (s.match(/[À-ÿ]/g) || []).length;
  const replacement = (s.match(/�/g) || []).length;
  const reasons = [];
  if (replacement > 0) reasons.push('U+FFFD replacement characters (' + replacement + ')');
  if (/[ÐÑ][\u0080-¿]/.test(s)) reasons.push('UTF-8 Cyrillic decoded as Latin-1 (Ð/Ñ pairs)');
  if (cyrillic === 0 && latin1Supplement >= 4 && latin1Supplement / Math.max(1, latin + latin1Supplement) > 0.3) reasons.push('Latin-1 supplement letters dominate (CP1251 decoded as Latin-1?)');
  return { length: s.length, cyrillic, latin, latin1Supplement, replacement, hasCyrillic: cyrillic > 0, hasLatin: latin > 0, hasBothScripts: cyrillic > 0 && latin > 0, mojibake: reasons.length > 0, mojibakeReasons: reasons };
}

/** Script classification of what the SERVER sent (title + body), excluding client-drawn button labels and chrome. */
function serverTextClass(title, body) {
  return classifyText(stripColorCodes(String(title ?? '') + '\n' + String(body ?? '')));
}

// ----------------------------------------------------------------------------- registration dialogs (--allow-registration)

// Anything that needs a real identity or something outside the game: the run STOPS and records it, nothing is typed.
const REG_STRONG_EXTERNAL = /e-?mail|эл\.?\s*почт|электронн|почт[аыуе]|captcha|капч|phone|телефон|\bsms\b|смс|verification code|код подтверждения|подтвердите\s+(свою\s+)?(почт|e-?mail|телефон|номер)|payment|оплат|credit|card number|банковск/i;
const REG_INPUT_EXTERNAL = /discord|дискорд|vk\.com|вконтакт|telegram|телеграм|forum|форум|referr|реферал|promo|промокод|invite|приглас|whatsapp/i;
const REG_PASSWORD = /парол|password|\bpass\b|пасс/i;
const REG_AGE = /возраст|\bage\b|сколько.*лет|years old|how old/i;
const REG_REJECTED = /wrong password|incorrect|неверн|не совпада|do(es)? ?n[o']?t match|попыт|attempts? (left|remaining)|too short|too long|слишком (корот|длин)/i;
const FAKE_AGE = '27';

/**
 * Classify a server dialog during a registration run. Pure. Input dialogs (style 1 input, style 3 password) are typed ONLY when they
 * ask for the throwaway password or a fake age; any external identity (email, captcha, phone, discord, forum, payment, referral)
 * or anything unrecognised returns a stop kind. List/message dialogs only stop on the strong external words.
 * Returns { kind: 'password' | 'age' | 'external' | 'rejected' | 'unknown' | 'ok', reason, text? } where text is the fake non-personal value to type for 'age'.
 */
function classifyRegistrationDialog({ style, title = '', body = '', buttons = [] } = {}) {
  const text = stripColorCodes(String(title) + '\n' + String(body)).replace(/\s+/g, ' ');
  const strong = REG_STRONG_EXTERNAL.exec(text);
  if (strong) return { kind: 'external', reason: 'needs something outside the game (matched "' + strong[0] + '")' };
  const isInput = style === 1 || style === 3;
  if (!isInput) return { kind: 'ok', reason: 'list/message dialog without external requirements' };
  const ext = REG_INPUT_EXTERNAL.exec(text);
  if (ext) return { kind: 'external', reason: 'input dialog asks for an external identity (matched "' + ext[0] + '")' };
  const rej = REG_REJECTED.exec(text);
  if (rej) return { kind: 'rejected', reason: 'the server reports a rejected input (matched "' + rej[0] + '"); not retrying' };
  if (REG_PASSWORD.test(text)) return { kind: 'password', reason: 'asks for a password' };
  if (REG_AGE.test(text)) return { kind: 'age', reason: 'asks for an age (a fake value is used)', text: FAKE_AGE };
  return { kind: 'unknown', reason: 'input dialog of unrecognised purpose; nothing typed' };
}

/**
 * Compare the dialog text the hook delivered with what the DOM shows. The DOM must contain the same
 * visible text (colour codes stripped, whitespace collapsed) and keep Cyrillic when the hook had it.
 */
function dialogTextVerdict(hookText, domText) {
  const norm = (t) => stripColorCodes(t).replace(/\s+/g, ' ').trim();
  const hook = norm(hookText), dom = norm(domText);
  const hookClass = classifyText(hook), domClass = classifyText(dom);
  if (hook === '') return { status: 'unknown', reason: 'dialog hook text empty', hookClass, domClass };
  if (hookClass.mojibake) return { status: 'fail', reason: 'hook text looks mangled: ' + hookClass.mojibakeReasons.join('; '), hookClass, domClass };
  if (domClass.mojibake) return { status: 'fail', reason: 'DOM text looks mangled: ' + domClass.mojibakeReasons.join('; '), hookClass, domClass };
  if (hookClass.hasCyrillic && !domClass.hasCyrillic) return { status: 'fail', reason: 'Cyrillic in the hook text is missing from the DOM', hookClass, domClass };
  const probe = hook.slice(0, 40);
  if (probe !== '' && !dom.includes(probe)) return { status: 'fail', reason: 'DOM does not contain the start of the hook text', hookClass, domClass };
  return { status: 'pass', reason: 'text intact (cyrillic ' + domClass.cyrillic + ', latin ' + domClass.latin + ')', hookClass, domClass };
}

// ----------------------------------------------------------------------------- (6) sustained mode, receive stats

const RECEIVE_STAT_FIELDS = ['orderedHeld', 'orderedHeldMax', 'orderedGapMaxMs', 'duplicatesDropped', 'windowSlides', 'windowSlidNumbers', 'window', 'windowMax', 'orderedRescued', 'orderedOlderDropped', 'naksSent'];

/**
 * Validate a `RakNetClient.receiveStats()` object (plus optional `rtt`). Returns null for anything that is
 * not an object carrying every documented numeric field (never invents zeros).
 */
function parseReceiveStats(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const field of RECEIVE_STAT_FIELDS) {
    if (!finite(raw[field]) || raw[field] < 0) return null;
    out[field] = raw[field];
  }
  // Keep every further finite non-negative number (wire diagnostics: ack/datagram rates, short-datagram count,
  // unacked age, ... added to RakNetClient.receiveStats() after the 2026-10-23 RevolutionX disconnect). They are
  // optional: a malformed extra is dropped, it never invalidates the documented fields.
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'rtt' || key in out) continue;
    if (finite(value) && value >= 0) out[key] = value;
  }
  if (raw.rtt !== undefined && raw.rtt !== null) { if (!finite(raw.rtt) || raw.rtt < 0) return null; out.rtt = raw.rtt; }
  return out;
}

/** Summarise a series of parsed receive-stats snapshots ([{ tMs, ...stats }]). */
function summarizeReceiveStats(series) {
  const rows = series.filter(Boolean);
  if (rows.length === 0) return { available: false };
  const max = (field) => rows.reduce((a, r) => Math.max(a, r[field] ?? 0), 0);
  const last = rows[rows.length - 1];
  return {
    available: true, samples: rows.length,
    orderedHeldPeak: Math.max(max('orderedHeld'), max('orderedHeldMax')), orderedHeldNowMax: max('orderedHeld'), orderedGapMaxMs: max('orderedGapMaxMs'),
    windowPeak: Math.max(max('window'), max('windowMax')), duplicatesDropped: last.duplicatesDropped, windowSlides: last.windowSlides,
    orderedRescued: last.orderedRescued, orderedOlderDropped: last.orderedOlderDropped,
    rttMs: stats(rows.map((r) => r.rtt)),
  };
}

/** The connection close detail texts that mean the ordered-hold safety valve fired. */
function isOrderedHoldClose(detail) {
  return /ordered[\s-]*hold|hold overflow/i.test(String(detail ?? ''));
}

/**
 * Per-minute buckets of the 1 Hz rows: [{ tSpawnMs, frames:{p50,p95,max}, heapMB, workerMsgsPerS }].
 * Rows flagged `marked` (screenshots, scenario input) are excluded from frame statistics.
 */
function minuteBuckets(rows) {
  const buckets = new Map();
  for (const r of rows) {
    if (!finite(r.tSustainMs)) continue;
    const minute = Math.floor(r.tSustainMs / 60000);
    if (!buckets.has(minute)) buckets.set(minute, []);
    buckets.get(minute).push(r);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([minute, list]) => {
    const frames = list.filter((r) => !r.marked).flatMap((r) => r.frameDeltas || []);
    const fs = stats(frames);
    const heap = list.map((r) => r.heapMB).filter(finite);
    return {
      minute, seconds: list.length,
      fpsMedian: finite(fs.p50) && fs.p50 > 0 ? round(1000 / fs.p50, 1) : null,
      frameMs: { p50: fs.p50, p95: fs.p95, p99: fs.p99, max: fs.max },
      over50ms: frames.filter((v) => v > 50).length, over100ms: frames.filter((v) => v > 100).length,
      heapMB: { first: heap[0] ?? null, last: heap.length ? heap[heap.length - 1] : null, max: heap.length ? Math.max(...heap) : null },
      workerMsgsPerS: round(stats(list.map((r) => r.workerMsgsPerS)).mean, 1),
      onlineSeconds: list.filter((r) => r.connection === 'online').length,
    };
  });
}

/**
 * Sustained-run verdict. `rows` are 1 Hz sustain rows, `opts.minSeconds` the required online time. No
 * performance threshold is asserted except heap growth, which is only reported as "check", never as a pass.
 */
function sustainedVerdict(rows, { minSeconds = 600, heapSlopeWarnMBPerMin = 50, closeDetails = [], livenessTailS = 30, minTrafficFraction = 0.8 } = {}) {
  if (rows.length === 0) return { status: 'unknown', reason: 'no sustain rows' };
  const online = rows.filter((r) => r.connection === 'online').length;
  const hold = closeDetails.find(isOrderedHoldClose);
  if (hold) return { status: 'fail', reason: 'connection closed by the ordered-hold valve: "' + hold + '"', onlineSeconds: online };
  if (online < minSeconds) return { status: 'fail', reason: 'only ' + online + ' s online of the required ' + minSeconds + ' s' + (closeDetails.length ? ' (connection closed: "' + closeDetails[closeDetails.length - 1] + '")' : ''), onlineSeconds: online };
  // liveness: "online" alone can be a zombie. Prefer observed net-in frames, else worker message rate.
  const trafficOf = (r) => (finite(r.netFramesPerS) ? r.netFramesPerS : r.workerMsgsPerS);
  const measured = rows.filter((r) => finite(trafficOf(r)));
  if (measured.length === 0) return { status: 'fail', reason: 'no traffic counters in the sustain rows: liveness cannot be shown', onlineSeconds: online };
  const tail = measured.slice(-livenessTailS);
  if (tail.reduce((a, r) => a + trafficOf(r), 0) <= 0) return { status: 'fail', reason: 'connection reports online but no traffic in the last ' + tail.length + ' s (zombie connection)', onlineSeconds: online };
  const live = measured.filter((r) => trafficOf(r) > 0).length / measured.length;
  if (live < minTrafficFraction) return { status: 'fail', reason: 'traffic present in only ' + Math.round(live * 100) + '% of seconds (need ' + Math.round(minTrafficFraction * 100) + '%)', onlineSeconds: online, trafficFraction: round(live, 3) };
  const slope = slopePerMinute(rows.filter((r) => finite(r.heapMB)).map((r) => ({ x: r.tSustainMs / 1000, y: r.heapMB })));
  const notes = [];
  if (slope !== null && slope > heapSlopeWarnMBPerMin) notes.push('heap slope ' + round(slope, 1) + ' MB/min exceeds ' + heapSlopeWarnMBPerMin + ': check for a leak');
  return { status: 'pass', reason: online + ' s online >= ' + minSeconds + ' s, traffic in ' + Math.round(live * 100) + '% of seconds, still flowing at the end' + (notes.length ? '; ' + notes.join('; ') : ''), onlineSeconds: online, trafficFraction: round(live, 3), heapSlopeMBPerMin: slope === null ? null : round(slope, 2), notes };
}

/**
 * True once the state sequence shows a connect attempt that then ended in 'closed' (a refusal or failure after
 * Connect). The initial 'closed' before the first 'connecting' does not count.
 */
function closedAfterConnect(states) {
  let engaged = false;
  for (const state of states) { if (state === 'connecting' || state === 'online') engaged = true; else if (state === 'closed' && engaged) return true; }
  return false;
}

/**
 * The last `n` 1 Hz rows, projected to the fields needed to understand a connection loss (state, traffic, raknet
 * receive/hold depth, frame and heap health), for the report.
 */
function finalWindow(rows, n = 60) {
  return rows.slice(-n).map((r) => ({
    tSpawnMs: r.tSpawnMs, tSustainMs: r.tSustainMs ?? null, phase: r.phase, connection: r.connection, session: r.session, detail: r.detail,
    workerMsgsPerS: r.workerMsgsPerS, netFramesPerS: r.netIn ? r.netIn.framesPerS : null, netBytesPerS: r.netIn ? r.netIn.bytesPerS : null,
    fpsP50: r.frames ? r.frames.p50 : null, heapMB: r.heapMB, raknet: r.raknet || null, health: r.local ? r.local.health : null,
  }));
}

/**
 * Findings about the APP (not the harness) that the evidence supports, for report.json `appFindings`:
 * tile hit boxes under other UI, labels offset from their hit boxes, and dialog buttons that produced no dialog event.
 */
function collectAppFindings(ev) {
  const out = [];
  const sk = ev && ev.skins;
  if (sk && Array.isArray(sk.tilesCoveredByOtherUi) && sk.tilesCoveredByOtherUi.length > 0) {
    out.push({ kind: 'textdraw tile hit boxes covered by other UI', count: sk.tilesCoveredByOtherUi.length, keys: sk.tilesCoveredByOtherUi.map((t) => t.key), coveredBy: [...new Set(sk.tilesCoveredByOtherUi.map((t) => (t.reaches && (t.reaches.insideTestid || t.reaches.tag)) || '?'))] });
  }
  if (sk && sk.alignment && sk.alignment.status === 'offset-defect') out.push({ kind: 'textdraw label drawn outside its own hit box', labels: sk.alignment.offsetLabels });
  const te = ev && ev.teles;
  if (te && Array.isArray(te.appFindings)) out.push(...te.appFindings);
  if (ev && ev.placeholder && ev.placeholder.placeholderSeconds > 5) out.push({ kind: 'local position placeholder for ' + ev.placeholder.placeholderSeconds + ' s after spawn', source: ev.placeholder.source, longestRunS: ev.placeholder.longestRunS });
  return out;
}

/**
 * Mark checklist items as tainted when source files changed during the run: the evidence applies to bytes that no longer
 * match the start of the run, so every item gets `tainted: true` and a visible prefix in its detail (`auto` is NOT changed).
 * `drift` is `[{ name, before, after }]`; an empty or missing list leaves the items as they are.
 */
function markTainted(items, drift) {
  if (!Array.isArray(drift) || drift.length === 0) return items;
  const sample = drift.slice(0, 3).map((d) => d.name).join(', ');
  return items.map((i) => ({ ...i, tainted: true, detail: '[TAINTED BY SOURCE DRIFT: ' + drift.length + ' file(s) changed during the run, e.g. ' + sample + '] ' + i.detail }));
}

/** Drift rows with before/after hashes (null = file absent on that side) from two `{ name: sha256 }` maps. */
function driftDetails(before, after, limit = 300) {
  const names = Object.keys({ ...(before || {}), ...(after || {}) }).filter((n) => (before || {})[n] !== (after || {})[n]).sort();
  return names.slice(0, limit).map((name) => ({ name, before: (before || {})[name] || null, after: (after || {})[name] || null, change: !(before || {})[name] ? 'added' : !(after || {})[name] ? 'removed' : 'modified' }));
}

/** Count connect attempts in a connection-state sequence: every entry into 'connecting' from another state. */
function countConnectAttempts(states) {
  let count = 0, previous = null;
  for (const state of states) { if (state === 'connecting' && previous !== 'connecting') count++; previous = state; }
  return count;
}

// ----------------------------------------------------------------------------- dialog click diagnostics, placeholder position, teardown

const CLICK_EVENTS = ['pointerdown', 'mousedown', 'mouseup', 'click'];
const CLICK_FIELDS = ['total', 'insideDialog', 'insideButton', 'whileLocked'];

/** Per-counter difference of two `window.__opensaDialogClicks` snapshots (cumulative counters). Null when either is missing. */
function diffDialogClicks(before, after) {
  if (!after || typeof after !== 'object' || !after.events) return null;
  const b = before && before.events ? before : { events: {}, buttonHandlerRuns: 0, opens: 0, lockedAtOpen: 0, lockReleases: 0 };
  const events = {};
  for (const e of CLICK_EVENTS) { events[e] = {}; for (const f of CLICK_FIELDS) events[e][f] = Math.max(0, ((after.events[e] || {})[f] || 0) - (((b.events || {})[e] || {})[f] || 0)); }
  const d = (k) => Math.max(0, (after[k] || 0) - (b[k] || 0));
  return { events, buttonHandlerRuns: d('buttonHandlerRuns'), opens: d('opens'), lockedAtOpen: d('lockedAtOpen'), lockReleases: d('lockReleases'), last: after.last || null };
}

/**
 * What the click counters say about ONE press: 'counters-missing' (app does not expose them), 'no-click-seen',
 * 'retargeted-by-lock' (clicks arrived while locked and none inside the dialog), 'lost-on-button' (click inside the
 * button, handler never ran), 'handler-ran' (the button handler ran), 'clicked-elsewhere'.
 */
function interpretDialogClicks(delta, { lockedBefore = null } = {}) {
  if (!delta) return { cause: 'counters-missing', detail: 'window.__opensaDialogClicks is not exposed by this app build' };
  const click = delta.events.click, up = delta.events.mouseup;
  if (delta.buttonHandlerRuns > 0) return { cause: 'handler-ran', detail: 'the dialog button handler ran ' + delta.buttonHandlerRuns + 'x' };
  if (click.insideButton > 0 || up.insideButton > 0) return { cause: 'lost-on-button', detail: 'a click landed inside the button but the handler never ran' };
  if ((click.whileLocked > 0 || up.whileLocked > 0 || lockedBefore) && click.insideDialog === 0) return { cause: 'retargeted-by-lock', detail: 'the pointer was locked (' + (lockedBefore || 'during the click') + '): clicks went to the locked element, none inside the dialog' };
  if (click.total === 0 && up.total === 0 && delta.events.mousedown.total === 0) return { cause: 'no-click-seen', detail: 'no pointer events were observed at all during the press' };
  return { cause: 'clicked-elsewhere', detail: 'clicks were seen (' + click.total + ') but none inside the dialog button' };
}

/**
 * Effective camera-to-player reference: while the destination placement is preparing for a spawn the local
 * position is a placeholder, so the camera distance is measured to the destination target instead, and the sample is
 * flagged `placeholder`. Otherwise the snapshot target (the local position) is used.
 */
function cameraReference(cameraPos, snapTarget, destination) {
  const placeholder = Boolean(destination && destination.state === 'preparing' && ['spawn', 'server'].includes(destination.source) && Array.isArray(destination.target) && destination.target.length >= 3);
  const reference = placeholder ? destination.target : snapTarget;
  return { placeholder, dist: distance3(cameraPos, reference), source: placeholder ? 'destination-target' : 'local-position' };
}

/** Seconds of placeholder position after spawn from 1 Hz rows `{ tMs, placeholder, destSource }`. */
function placeholderSummary(rows, { spawnAtMs, intervalMs = 1000, windowS = 60 } = {}) {
  if (!finite(spawnAtMs)) return { spawnSeen: false, placeholderSeconds: 0, longestRunS: 0, firstRunStartS: null, source: null };
  // only the arrival window: later teleports (/teles) prepare a destination again and are not the spawn placeholder
  const after = rows.filter((r) => finite(r.tMs) && r.tMs >= spawnAtMs && r.tMs <= spawnAtMs + windowS * 1000);
  let seconds = 0, longest = 0, run = 0, firstStart = null, source = null;
  for (const r of after) {
    if (r.placeholder) { seconds++; run++; longest = Math.max(longest, run); if (firstStart === null) firstStart = Math.round((r.tMs - spawnAtMs) / 100) / 10; source = source || r.destSource || null; } else run = 0;
  }
  return { spawnSeen: true, placeholderSeconds: Math.round(seconds * intervalMs / 1000), longestRunS: Math.round(longest * intervalMs / 1000), firstRunStartS: firstStart, source };
}

/**
 * How long the destination placement ("Loading area...") was preparing after spawn, measured separately from the placeholder:
 * rows `{ tMs, state }` (destination.state). Returns seconds preparing in the arrival window and when it first read ready.
 */
function destinationTiming(rows, { spawnAtMs, windowS = 60, intervalMs = 1000 } = {}) {
  if (!finite(spawnAtMs)) return { preparingSeconds: null, firstReadyAtS: null, samples: 0 };
  const within = rows.filter((r) => finite(r.tMs) && r.tMs >= spawnAtMs && r.tMs <= spawnAtMs + windowS * 1000 && r.state);
  const preparing = within.filter((r) => r.state === 'preparing').length;
  const ready = within.find((r) => r.state === 'ready');
  return { preparingSeconds: Math.round(preparing * intervalMs / 1000), firstReadyAtS: ready ? Math.round((ready.tMs - spawnAtMs) / 100) / 10 : null, samples: within.length };
}

/**
 * Truthful teardown telemetry from what was observed: `pre` (state before), `click` ({ attempted, clicked, error, ... }),
 * `after` (state after the wait). Replaces the old boolean pair that read false when no click was needed or possible.
 */
function classifyDisconnect({ pre, click, after }) {
  const preClosed = Boolean(pre && pre.connection === 'closed');
  const afterClosed = Boolean(after && after.connection === 'closed');
  const clicked = Boolean(click && click.clicked);
  let closedBy;
  if (preClosed) closedBy = 'already closed before teardown (' + ((pre && pre.detail) || 'no detail') + '): no Disconnect click needed';
  else if (clicked && afterClosed) closedBy = 'real Disconnect click';
  else if (clicked) closedBy = 'real Disconnect click, but the session was still ' + ((after && after.connection) || 'unknown') + ' after the wait';
  else if (click && click.attempted) closedBy = 'Disconnect click FAILED (' + (click.error || 'unknown') + '): the session was ' + (afterClosed ? 'closed anyway' : 'left online') + ' when the browser closed';
  else closedBy = 'no Disconnect control available (' + ((click && click.reason) || 'not visible') + '): browser closed with the session ' + ((pre && pre.connection) || 'unknown');
  return { disconnectClicked: clicked, disconnectedCleanly: preClosed ? null : (clicked && afterClosed), closedBy, preClosed, afterClosed };
}

// ----------------------------------------------------------------------------- pixels, pitch, pointer lock, leaf rows

/**
 * Classify a decoded RGBA image into 16x16 blocks inside `crop` ([x0, x1, y0, y1] fractions): a block is `textured` when at least
 * `textureShare` of its pixels differ from their right/lower neighbour by more than `flatTolerance` in some channel,
 * else `black` (mean luminance < 22) or `sky` (flat and lit: smooth sky gradients, solid fills). Returns block fractions and a
 * classification: `world` (textured >= worldMin), `empty` (textured < emptyMax: sky-only or black-only), else `uncertain`.
 * Server text overlays are textured too, so an overlay-only void lands in `uncertain`, never `world`.
 */
function classifyImage(img, { crop = [0.2, 0.8, 0.12, 0.7], block = 16, textureShare = 0.25, flatTolerance = 5, worldMin = 0.3, emptyMax = 0.1 } = {}) {
  if (!img || !finite(img.width) || !finite(img.height) || !img.data || img.data.length < img.width * img.height * 4) return null;
  const { width: w, height: h, data } = img;
  const x0 = Math.floor(w * crop[0]), x1 = Math.floor(w * crop[1]), y0 = Math.floor(h * crop[2]), y1 = Math.floor(h * crop[3]);
  let blocks = 0, textured = 0, black = 0, sky = 0;
  for (let by = y0; by + block <= y1; by += block) {
    for (let bx = x0; bx + block <= x1; bx += block) {
      let detail = 0, lum = 0, n = 0;
      for (let y = by; y < by + block - 1; y++) {
        for (let x = bx; x < bx + block - 1; x++) {
          const i = (y * w + x) * 4, j = i + 4, k = i + w * 4;
          const d = Math.max(Math.abs(data[i] - data[j]), Math.abs(data[i + 1] - data[j + 1]), Math.abs(data[i + 2] - data[j + 2]), Math.abs(data[i] - data[k]), Math.abs(data[i + 1] - data[k + 1]), Math.abs(data[i + 2] - data[k + 2]));
          if (d > flatTolerance) detail++;
          lum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          n++;
        }
      }
      blocks++;
      if (detail / n >= textureShare) textured++; else if (lum / n < 22) black++; else sky++;
    }
  }
  if (blocks === 0) return null;
  const round3 = (v) => Math.round(v * 1000) / 1000;
  const t = textured / blocks;
  return { blocks, textured: round3(t), black: round3(black / blocks), sky: round3(sky / blocks), classification: t >= worldMin ? 'world' : t < emptyMax ? 'empty' : 'uncertain' };
}

/**
 * Item 1 from the spawn screenshots (`[{ name, classification, textured }]` in time order, the +1.5 s shot first): the world must be
 * visible once the scene has settled (+10 s and the last shot); an empty +1.5 s shot with a world later is `partial` (it appeared late).
 * `uncertain` shots never pass. No decodable screenshot is `unknown`.
 */
function spawnPixelsVerdict(shots) {
  const usable = shots.filter((s) => s && s.classification);
  if (usable.length === 0) return { status: 'unknown', reason: 'no decodable spawn screenshot' };
  const desc = usable.map((s) => s.name + ' ' + s.classification + ' (' + s.textured + ')').join(', ');
  // shots are identified by NAME, never by position: the +1.5 s shot is the early one, everything else (+10 s, +end) is settled
  const early = usable.filter((s) => /1\.5s/.test(s.name));
  const settled = usable.filter((s) => !/1\.5s/.test(s.name));
  if (settled.length === 0) return { status: 'unknown', reason: 'no decodable settled screenshot (+10 s / +end), only the early one: ' + desc };
  if (settled.some((s) => s.classification === 'empty')) return { status: 'fail', reason: 'a settled spawn screenshot is empty (sky-only or black-only): ' + desc };
  if (early.length > 0 && usable.every((s) => s.classification === 'world')) return { status: 'pass', reason: 'world visible in every spawn screenshot: ' + desc };
  const note = early.length === 0 ? ' (the +1.5 s shot is missing or undecodable)' : '';
  return { status: 'partial', reason: 'world detail not clear in every spawn screenshot' + note + ': ' + desc + '; needs the human look (server text overlays over sky can read uncertain)' };
}

/** Camera elevation above the horizontal in degrees, from camera and target positions (z up); null for bad input or a zero offset. */
function cameraPitchDeg(cameraPos, target) {
  if (!Array.isArray(cameraPos) || !Array.isArray(target) || cameraPos.length < 3 || target.length < 3) return null;
  const dx = cameraPos[0] - target[0], dy = cameraPos[1] - target[1], dz = cameraPos[2] - target[2];
  if (![dx, dy, dz].every(Number.isFinite) || (dx === 0 && dy === 0 && dz === 0)) return null;
  return Math.atan2(dz, Math.hypot(dx, dy)) * 180 / Math.PI;
}

/**
 * Next real mouse-move delta (pixels, vertical) to bring the follow-camera pitch back to `target`: done within `tolerance`;
 * the first move uses a default sign, later moves keep the sign while the error shrinks and flip it when the last move made it worse.
 */
function nextPitchMove({ pitch, target, tolerance = 8, step = 40, last = null }) {
  if (!finite(pitch) || !finite(target)) return { done: true, reason: 'pitch unknown' };
  const error = Math.abs(pitch - target);
  if (error <= tolerance) return { done: true, reason: 'within tolerance', error };
  let sign = 1;
  if (last && finite(last.dy) && finite(last.errorBefore)) sign = error > last.errorBefore ? -Math.sign(last.dy) : Math.sign(last.dy);
  return { done: false, dy: sign * step, error };
}

/**
 * What to do to release the canvas pointer lock before a real click: nothing when unlocked, `exit` (document.exitPointerLock) first,
 * then Escape once ONLY when no dialog and no chat input is open (Escape in those closes/cancels them or pauses the game).
 */
function planPointerRelease({ lockedTag, dialogOpen, chatFocused, triedExit, selecting = false, menuOpen = false }) {
  if (!lockedTag) return { action: 'none', reason: 'pointer not locked' };
  if (!triedExit) return { action: 'exit', reason: 'document.exitPointerLock()' };
  if (dialogOpen || chatFocused || selecting || menuOpen) return { action: 'skip', reason: dialogOpen ? 'a dialog is open: Escape would answer it' : chatFocused ? 'chat is focused: Escape would cancel the draft' : selecting ? 'textdraw selection mode is on: Escape is the app cancel key (a server-visible event)' : 'a menu is visible: Escape would act on it' };
  return { action: 'escape', reason: 'still locked after exitPointerLock, no dialog or chat open' };
}

const RISKY_ROW = /\b(?:delete|remove|reset|wipe|admin|ban|kick|clear|buy|purchase|donate|premium|vip|shop|logout|log out|quit|password|register|save|unregister)\b/i;
const MONEY_ROW = /[$€£]\s*\d|\d\s*[$€£]|\b\d+(?:[.,]\d+)?\s*(?:usd|eur|gbp|coins?|credits?|points?|cash|money|apples?)\b|\b(?:price|cost|costs|fee)\b/i;

/**
 * Leaf selection with a safety screen: the first row that is not navigation AND not risky (delete/remove/reset/admin/ban/kick/clear/buy/
 * purchase/logout/quit/password/register/save/...) and carries no money or price pattern. Returns `{ index, skipped, allRisky }`; `index` is
 * null when no safe row exists, and `allRisky` is true when that is because every non-navigation candidate was risky (the walk must stop and report).
 */
function pickLeafRowChecked(rows) {
  const clean = (r) => String(r).replace(/\{[0-9a-fA-F]{6}\}/g, '').trim();
  const nav = /^\s*(?:<<?|«|\.\.|(?:back|close|cancel|prev(?:ious)?|next|exit|return|main menu)\b)/i;
  const skipped = [];
  let candidates = 0;
  for (let i = 0; i < (rows || []).length; i++) {
    const r = rows[i];
    if (typeof r !== 'string' || clean(r) === '' || nav.test(clean(r))) continue;
    candidates++;
    const text = clean(r);
    if (RISKY_ROW.test(text)) { skipped.push({ index: i, text, why: 'destructive or privileged entry' }); continue; }
    if (MONEY_ROW.test(text)) { skipped.push({ index: i, text, why: 'money or price pattern' }); continue; }
    return { index: i, skipped, allRisky: false };
  }
  return { index: null, skipped, allRisky: candidates > 0 && skipped.length === candidates };
}

/** First selectable row that is not navigation (Back/Close/Cancel/Prev/Next/...): the leaf to teleport to. Null when none. */
function pickLeafRow(rows) {
  return pickLeafRowChecked(rows).index;
}

// ----------------------------------------------------------------------------- raw textdraw dump

/** RPC 134 fields (netcode/textdraw.ts PlayerShowTextDraw) every raw dump row must carry. */
const RAW_TEXTDRAW_FIELDS = ['PlayerTextDraw', 'TextDrawID', 'UseBox', 'Alignment', 'Proportional', 'LetterSize', 'LetterColour', 'TextSize', 'BoxColour', 'Shadow', 'Outline', 'BackgroundColour', 'Style', 'Selectable', 'Position', 'Model', 'Rotation', 'Zoom', 'Color1', 'Color2', 'Text'];

/**
 * Make a textdraw string readable without losing information: control characters and `~n~` stay visible as escapes
 * (JSON-style), and every run of 2 or more spaces becomes `{N sp}` so padding used to force wrapping is countable.
 */
function describeTextEscapes(text) {
  if (typeof text !== 'string') return null;
  const escaped = JSON.stringify(text).slice(1, -1);
  const spaces = [];
  const view = escaped.replace(/ {2,}/g, (run) => { spaces.push(run.length); return '{' + run.length + ' sp}'; });
  return { view, length: text.length, newlines: (text.match(/~n~/g) || []).length + (text.match(/\n/g) || []).length, spaceRuns: spaces, trailingSpaces: (text.match(/ +$/) || [''])[0].length };
}

/**
 * Normalise one raw show event row (`{ key, ...RPC134 fields }`) into the dump format and list which documented
 * fields are absent. Returns null for a non-object. Nothing is invented: absent fields stay undefined and are listed.
 */
function normalizeRawTextdraw(row) {
  if (!row || typeof row !== 'object') return null;
  const missing = RAW_TEXTDRAW_FIELDS.filter((f) => row[f] === undefined);
  const vec = (v) => (v && typeof v === 'object' ? v : undefined);
  return {
    key: row.key, id: row.TextDrawID, playerTextDraw: row.PlayerTextDraw,
    text: describeTextEscapes(row.Text), rawText: row.Text,
    letterSize: vec(row.LetterSize), textSize: vec(row.TextSize), position: vec(row.Position), rotation: vec(row.Rotation),
    letterColour: row.LetterColour, boxColour: row.BoxColour, backgroundColour: row.BackgroundColour,
    style: row.Style, alignment: row.Alignment, selectable: row.Selectable, model: row.Model, zoom: row.Zoom, color1: row.Color1, color2: row.Color2,
    useBox: row.UseBox, proportional: row.Proportional, shadow: row.Shadow, outline: row.Outline, missing,
  };
}

// ----------------------------------------------------------------------------- misc

/** "Airports, Los Santos Airport" -> ['Airports','Los Santos Airport']; rejects empty/oversized paths. */
function parseMenuPath(value) {
  const parts = String(value ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) throw new Error('menu path is empty');
  if (parts.length > 4) throw new Error('menu path deeper than 4 levels');
  return parts;
}

/** Replace every occurrence of `secret` (when non-empty) so it never reaches a log. */
function redact(text, secret) {
  const s = String(text ?? '');
  if (!secret) return s;
  const escaped = JSON.stringify(secret).slice(1, -1); // as it appears inside a JSON-encoded log line
  return s.split(secret).join('<redacted>').split(escaped).join('<redacted>');
}

// ----------------------------------------------------------------------------- report checklist

/**
 * Turn the collected evidence into the checklist the run prints. `auto` is one of pass | fail | partial |
 * unknown | not-run. It is an AUTOMATIC pre-check only: `human` names the screenshots that must be opened.
 */
function buildChecklist(ev) {
  const items = [];
  const add = (id, title, auto, detail, human) => items.push({ id, title, auto, detail, human });

  const sp = ev.spawn && ev.spawn.verdict;
  const respawnFail = ((ev.spawn && ev.spawn.respawns) || []).filter((r) => r.verdict.status === 'fail');
  const later = (ev.spawn && ev.spawn.farEpisodes) || [];
  let spawnAuto = !sp ? 'unknown' : respawnFail.length > 0 && sp.status === 'pass' ? 'fail' : sp.status;
  if (spawnAuto === 'pass' && later.length > 0) spawnAuto = 'partial'; // far camera later in the run (maybe a server cutscene): inspect
  // With decodable spawn screenshots the world is judged by pixels (the server may legitimately script the camera far from the player):
  // the camera distance alone (only counted while the camera is NOT scripted) can fail the item only together with a bad frame or a follow camera far away.
  const px = ev.spawn && ev.spawn.pixels && ev.spawn.pixels.verdict;
  let pixelNote = '';
  if (px && px.status !== 'unknown') {
    const camFail = (sp && sp.status === 'fail') || respawnFail.length > 0;
    spawnAuto = px.status === 'pass' ? (camFail ? 'fail' : later.length > 0 ? 'partial' : 'pass') : px.status;
    pixelNote = 'pixels: ' + px.reason + '; ';
  }
  add('1', 'first spawn shows the world (judged by screenshot pixels; camera distance only counts while the camera is not server-scripted)', spawnAuto,
    pixelNote + (sp ? 'camera: ' + sp.reason : 'no camera verdict') + '; camera/spectate events logged: ' + ((ev.spawn && ev.spawn.cameraEventCount) || 0)
      + (respawnFail.length ? '; ' + respawnFail.length + ' respawn(s) with the camera far from the player' : '')
      + (later.length ? '; ' + later.length + ' far-camera episode(s) in the run (first at +' + Math.round((later[0].startMs - (ev.spawn.spawnAtMs || later[0].startMs)) / 1000) + ' s, max ' + round(later[0].maxDistM, 1) + ' m)' : '')
      + ((ev.spawn && ev.spawn.cameraFlags && ev.spawn.cameraFlags.length) ? '; live far-flag raised ' + ev.spawn.cameraFlags.length + ' time(s)' : ''),
    'open 02-spawn+1.5s, 03-spawn+10s, 04-spawn+end (and flag-camera-far-*.png if present): ground, ped and buildings visible, not a sky-only frame');

  const place = ev.placeholder;
  if (place) {
    const n = place.placeholderSeconds;
    // informational (the world-visible check is item 1): PASS up to 5 s of placeholder as long as the destination became ready, PARTIAL above that or when it never became ready
    const destKnown = Boolean(place.destination) && place.destination.firstReadyAtS !== undefined;
    const neverReady = destKnown && place.destination.firstReadyAtS === null;
    const dest = place.destination && place.destination.preparingSeconds !== null && place.destination.preparingSeconds !== undefined
      ? '; destination (Loading area) preparing for ' + place.destination.preparingSeconds + ' s, ready at +' + (place.destination.firstReadyAtS ?? '?') + ' s' : '';
    add('1b', 'local position is placed at the spawn (placeholder is informational: <= 5 s and the destination became ready)', !place.spawnSeen ? 'unknown' : n > 5 || neverReady ? 'partial' : 'pass',
      (n > 5 ? 'local position placeholder for ' + n + ' s after spawn (over the 5 s allowance)' : n > 1 ? 'local position placeholder for ' + n + ' s after spawn (within the 5 s allowance)' : 'no placeholder period beyond 1 s (' + n + ' s)')
        + (neverReady ? '; the destination placement never became ready' : '')
        + (n > 1 ? ' (destination placement preparing, source ' + (place.source || '?') + '); camera-to-player checks used the destination target meanwhile (not an item 1 failure)' : '') + dest,
      'compare the position in samples.jsonl local.position and destination with the world visible in 02-spawn+1.5s');
  }

  const ping = ev.ping || {};
  add('2', 'scoreboard ping is a real value, not 65535', !ping.ran ? 'not-run' : ping.error ? 'unknown' : ping.verdict ? ping.verdict.status : 'unknown',
    ping.error ? 'scenario error: ' + ping.error : ping.verdict ? ping.verdict.reason : 'scoreboard scenario did not run', 'open 06-scoreboard-*s: own row highlighted, Ping column numeric');

  const sk = ev.skins;
  if (!sk || !sk.ran) add('3a', '/skins textdraw selection by real clicks', 'not-run', 'skins scenario did not run', 'open 10-skins-grid, 11/12/13-*');
  else if (sk.error) add('3a', '/skins textdraw selection by real clicks', 'unknown', 'scenario error: ' + sk.error, 'open 10-skins-grid, 11/12/13-*');
  else if (!sk.selectionBegan) {
    // A server that never opens textdraw selection is a server-side refusal/no-op (wrong command, a gating
    // dialog left open, no selectable textdraws served), not a client defect: record what it served instead
    // (the scenario dumps the dialog/textdraw state into sk.serverState) and grade unknown, never fail.
    const ss = sk.serverState || {};
    const why = [];
    if (ss.dialog) why.push('the server held a dialog open ("' + ss.dialog.title + '", style ' + ss.dialog.style + ') through the whole window (possibly gated on closing it first)');
    else if (typeof ss.selectableTextdraws === 'number') why.push(ss.selectableTextdraws > 0
      ? ss.selectableTextdraws + ' selectable textdraw(s) of ' + ss.textdrawsShown + ' shown, but selection mode never began'
      : (ss.textdrawsShown || 0) + ' textdraw(s) shown, none selectable');
    if (Array.isArray(sk.chatTail) && sk.chatTail.length > 0) why.push('server chat tail: ' + JSON.stringify(sk.chatTail.slice(-3)));
    add('3a', '/skins textdraw selection by real clicks', 'unknown',
      'textdraw selection mode never began after /skins (10 s window) — RECORDED as a server-side refusal/no-op, the clicks were never tested (no client defect implied: the command was sent by real chat input)'
        + (why.length ? '; ' + why.join('; ') : '; no dialog, no selectable textdraw and no chat reply was recorded'),
      'open 10-skins-no-selection and textdraws-raw.json (label skins-no-selection): what the server served instead of the selection');
  } else {
    const clicks = sk.clicks || [];
    const label = clicks.find((c) => c.target === 'label centre');
    const box = clicks.find((c) => c.target === 'nearest hit box centre');
    const tile = clicks.find((c) => c.target === 'tile');
    const align = sk.alignment ? sk.alignment.status : 'unknown';
    const covered = (sk.tilesCoveredByOtherUi || []).length > 0;
    const sprite = clicks.find((c) => c.target === 'sprite quad centre');
    const tileOk = Boolean(tile && (tile.selectionEnded || tile.skinChanged));
    const detail = 'alignment ' + align + (sk.alignment && sk.alignment.offsetLabels.length ? ' (offset labels: ' + sk.alignment.offsetLabels.join(', ') + ')' : '')
      + (sk.alignment && sk.alignment.skippedSprites && sk.alignment.skippedSprites.length ? ' (label alignment skipped for ' + sk.alignment.skippedSprites.length + ' sprite button(s): they draw textures, not labels)' : '')
      + (sprite ? '; sprite button click ' + (sprite.pageChanged ? 'changed the page' : 'did nothing')
        + (sprite.via === 'label-over-sprite' && sprite.label ? ' (sprite quad picked by the label "' + sprite.label + '" over it)' : sprite.via === 'rightmost' ? ' (rightmost-sprite guess: no matching label over any sprite)' : '') : '')
      + '; label-centre click ' + (label ? (label.pageChanged ? 'worked' : 'did nothing') : 'not attempted')
      + (box ? '; box click ' + (box.pageChanged ? 'worked' : 'did nothing') : '')
      + '; tile click ' + (tile ? (tileOk ? 'selected a skin' : 'had no effect') : 'not attempted')
      + (covered ? '; APP LAYOUT FINDING: ' + sk.tilesCoveredByOtherUi.length + ' tile hit box centre(s) are under other UI (' + [...new Set(sk.tilesCoveredByOtherUi.map((t) => (t.reaches && t.reaches.insideTestid) || (t.reaches && t.reaches.tag) || '?'))].join(', ') + '), see report.json appFindings' : '');
    const worked = Boolean(label && label.pageChanged) || Boolean(box && box.pageChanged) || Boolean(sprite && sprite.pageChanged); // a Next click that did nothing is not a pass
    const spriteOnly = align === 'sprites-only';
    const complete = (Boolean(label) || Boolean(sprite)) && worked && (align === 'aligned' || spriteOnly) && tileOk; // covered tiles are an app layout finding (appFindings), not a harness failure
    const auto = align === 'offset-defect' || (label && !label.pageChanged && box && box.pageChanged) ? 'fail' : complete ? 'pass' : tile || align === 'no-labels' || align === 'no-own-labels' || !label ? 'partial' : 'unknown';
    add('3a', '/skins textdraw selection by real clicks (hit rects vs labels)', auto, detail, 'open 10-skins-grid (box rects vs labels), 11/12/13: previews are skin images, not "model N zoom" text; hover highlight; tiles not hidden by chat');
  }

  const te = ev.teles;
  if (!te || !te.ran) add('3b', '/teles menu selection by real clicks', 'not-run', 'teles scenario did not run', 'open the dialog-*-teles-* and 14-after-teles screenshots');
  else if (te.error) add('3b', '/teles menu selection by real clicks', 'unknown', 'scenario error: ' + te.error, 'open the dialog-*-teles-* screenshots');
  else {
    const levels = te.levels || [];
    const bad = levels.filter((l) => !l.ok);
    const enterFallback = levels.filter((l) => l.usedEnterFallback);
    const notShown = levels.length > 0 && levels[0].shown === false;
    const walkStopped = te.leafWalkStopped ? 'the multi-level walk stopped at level ' + te.leafWalkStopped.level + ' (' + te.leafWalkStopped.reason + '; skipped: ' + (te.leafWalkStopped.skipped || []).map((r) => JSON.stringify(r.text)).join(', ') + '); ' : '';
    const dead = te.healthAfter !== undefined && te.healthAfter !== null && te.healthAfter <= 0;
    add('3b', '/teles menu selection by real clicks', notShown ? 'unknown' : enterFallback.length > 0 ? 'fail' : levels.length > 0 && bad.length === 0 && te.moved && !dead ? 'pass' : bad.length > 0 ? 'fail' : 'partial',
      walkStopped + (enterFallback.length ? 'the real button click did NOT work at level ' + enterFallback.map((l) => l.level).join(',') + ' and only the Enter fallback answered (app finding); ' : '') + (levels.find((l) => l.error && l.shown !== false) ? 'level ' + levels.find((l) => l.error && l.shown !== false).level + ': ' + levels.find((l) => l.error && l.shown !== false).error + '; ' : '') + (te.closeDialogs && te.closeDialogs.openAfter ? 'A DIALOG WAS STILL OPEN after the scenario; ' : '') +
      (notShown ? 'no /teles dialog appeared (server said: ' + JSON.stringify((levels[0].chatTail || []).slice(-2)) + '); the clicks were never tested; ' : '') + levels.length + ' level(s), ' + bad.length + ' failed' + (te.movedMetres !== null && te.movedMetres !== undefined ? '; moved ' + te.movedMetres + ' m' : '') + (dead ? '; player had 0 health afterwards (a death can move the position)' : ''), 'open dialog-*-teles-* (rows readable, selected row highlighted) and 14-after-teles (world around the new position)');
  }

  const wp = ev.weapons || {};
  let weaponAuto = !wp.ran ? 'not-run' : wp.error ? 'unknown' : wp.verdict ? wp.verdict.status : 'unknown';
  if (weaponAuto === 'n/a') { /* nothing to cycle */ } else if (weaponAuto === 'pass' && wp.reverse && wp.reverse.status !== 'pass') weaponAuto = wp.reverse.status === 'fail' ? 'fail' : 'partial';
  add('4', 'Q/E weapon cycle visits fists', weaponAuto,
    wp.error ? 'scenario error: ' + wp.error : (wp.verdict ? 'E: ' + wp.verdict.reason : 'weapons scenario did not run') + (wp.reverse ? '; Q: ' + wp.reverse.status + ' (' + wp.reverse.reason + ')' : ''), 'open 07-weapon-start, 08-weapon-fists (HUD icon shows UNARMED / fist), 09-weapon-end');

  const dl = ev.dialogs || [];
  if (dl.length === 0) add('5', 'Cyrillic + Latin dialog text', 'not-run', 'no dialog was dumped', 'open the dialog-*.png screenshots');
  else {
    const failed = dl.filter((d) => d.status === 'fail');
    const cyr = dl.some((d) => d.cyrillic > 0), lat = dl.some((d) => d.latin > 0);
    const auto = failed.length > 0 ? 'fail' : cyr && lat ? 'pass' : 'partial';
    add('5', 'Cyrillic + Latin dialog text', auto, dl.length + ' dialog(s) dumped, ' + failed.length + ' failed text check; Cyrillic ' + (cyr ? 'seen' : 'NOT seen (this server showed none)') + ', Latin ' + (lat ? 'seen' : 'not seen')
      + (failed.length ? ' (' + failed[0].reason + ')' : ''), 'open every dialog-*.png and compare with dialog-*.txt: no mojibake, glyphs readable, colours as sent');
  }

  const su = ev.sustained || {};
  const rx = su.receive || { available: false };
  let base = !su.ran ? 'not-run' : su.error ? 'unknown' : su.verdict ? su.verdict.status : 'unknown';
  const shortRun = su.ran && finite(su.requestedMinutes) && su.requestedMinutes < 10;
  const uiOpenSeconds = (su.dialogOpenSeconds || 0) + (su.selectingSeconds || 0);
  const uiOpen = su.ran && finite(su.observedSeconds) && su.observedSeconds > 0 && uiOpenSeconds / su.observedSeconds >= 0.1;
  if (base === 'pass' && (shortRun || uiOpen || !rx.available)) base = 'partial';
  add('6', 'sustained 10+ minute sampling (frame time, heap, worker msg rate, raknet receive/hold depth)', base,
    su.error ? 'scenario error: ' + su.error : (uiOpen ? 'A DIALOG OR SELECTION WAS OPEN for ' + uiOpenSeconds + ' of ' + su.observedSeconds + ' sustain seconds (not a clean in-world measurement); ' : '') + (su.activity && su.activity.enabled ? 'activity on (' + (su.activity.actions || []).filter((a) => !a.skipped).length + ' real taps every ' + su.activity.intervalS + ' s); ' : 'idle (no input during sustain); ') + (su.endedEarly ? 'CONNECTION LOST after ' + Math.round((su.endedEarly.afterMs || 0) / 1000) + ' s of sustain: "' + su.endedEarly.detail + '" (' + (su.onlineSeconds ?? '?') + ' s online; the last 60 s are in final-60s.json and report.json summary.sustained.finalSamples); ' : '') + (shortRun ? 'ONLY ' + su.requestedMinutes + ' minute(s) requested, the acceptance run needs >= 10; ' : '') + (su.verdict ? su.verdict.reason : 'sustain scenario did not run')
      + '; raknet receiveStats ' + (rx.available ? 'sampled ' + rx.samples + 'x (held peak ' + rx.orderedHeldPeak + ', gap max ' + rx.orderedGapMaxMs + ' ms, window peak ' + rx.windowPeak + ')' : 'UNAVAILABLE (worker probe ' + (su.workerProbe || 'off') + '; see README minimal patch)'),
    'open 15-sustain-start, 16-sustain-*min, 17-sustain-end; read sustain-minutes.json and report.json summary.sustained');
  return items;
}

module.exports = {
  finite, round, percentile, stats, slopePerMinute, distance3,
  cameraFarEpisodes, firstSpawnWorldVerdict, describeCameraEvent,
  parsePing, classifyPing, pingVerdict, PING_SENTINEL,
  alignTextdraws, alignOwnLabels, weaponCycleVerdict, finalWindow,
  stripColorCodes, classifyText, dialogTextVerdict,
  RECEIVE_STAT_FIELDS, parseReceiveStats, summarizeReceiveStats, isOrderedHoldClose, minuteBuckets, sustainedVerdict,
  diffDialogClicks, interpretDialogClicks, cameraReference, placeholderSummary, destinationTiming, classifyDisconnect,
  isSpriteHit, pickTextdrawHit, pickSpriteButton, selectNextTextdraw, rawTextdrawQuad, classifyImage, pickLeafRowChecked, RISKY_ROW, MONEY_ROW, spawnPixelsVerdict, cameraPitchDeg, nextPitchMove, planPointerRelease, pickLeafRow,
  RAW_TEXTDRAW_FIELDS, describeTextEscapes, normalizeRawTextdraw, parseMenuPath, redact, markTainted, driftDetails, buildChecklist, collectAppFindings, serverTextClass, countConnectAttempts, closedAfterConnect, classifyRegistrationDialog, FAKE_AGE,
};
