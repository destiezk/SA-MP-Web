/** Page-side (browser) functions of the public-run harness. 2026-10-23.
 *
 * Every function here is stringified by Playwright (`page.evaluate(fn)` / `addInitScript(fn)`), so each one
 * is SELF-CONTAINED: it may use only its argument, `window`, `document` and globals, never a closure or
 * a require. They only READ existing hooks and DOM (window.__opensaMp, __opensaCamera, the scoreboard
 * table, the textdraw hit layer, the dialog panel). No setters, no synthetic input events. They are kept in
 * their own module so verify-public-run-page.test.cjs can run them against a jsdom replica of the markup.
 */
'use strict';

/** addInitScript: passive meter (rAF deltas, longtask observer, Worker message counters incl. netStats events). */
function installMeter() {
  if (window.__publicRunMeter) return;
  const m = (window.__publicRunMeter = {
    frames: [], lastFrame: 0, framesTotal: 0, longTasks: [], workers: 0, workerMsgsTotal: 0, workerMsgs: {}, workerItems: {}, workerPosts: {},
    objects: new Set(), textdraws: new Set(), tdInfo: {}, tdRaw: {}, tdHistory: [], worldHistory: [], labelHistory: [], worldTypes: {}, subscribed: false, events: [], dialogs: [], netStatsMsgs: [],
    sounds: {}, soundEvents: [], soundEventsDropped: 0,
  });
  const tick = (now) => {
    if (m.lastFrame) { if (m.frames.length < 20000) m.frames.push(now - m.lastFrame); m.framesTotal++; }
    m.lastFrame = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) m.longTasks.push(entry.duration); }).observe({ type: 'longtask', buffered: true }); } catch { /* unsupported */ }
  const NativeWorker = window.Worker;
  if (NativeWorker) {
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        m.workers++;
        const post = this.postMessage.bind(this);
        this.postMessage = (message, ...rest) => { const key = (message && message.type) || '?'; m.workerPosts[key] = (m.workerPosts[key] || 0) + 1; return post(message, ...rest); };
        this.addEventListener('message', ({ data }) => {
          m.workerMsgsTotal++;
          const key = data && data.type === 'event' ? 'event:' + data.name : (data && data.type) || '?';
          m.workerMsgs[key] = (m.workerMsgs[key] || 0) + 1;
          const payload = data && data.payload;
          if (Array.isArray(payload)) m.workerItems[key] = (m.workerItems[key] || 0) + payload.length;
          // Only present if the staged netStats patch is applied (see README): the worker posts receiveStats().
          if (data && data.type === 'event' && /^(netStats|rakStats|receiveStats)$/.test(data.name) && m.netStatsMsgs.length < 4000) m.netStatsMsgs.push({ t: Date.now(), payload });
        });
      }
    };
  }
}

/** Passive subscriptions the UI itself uses: world objects, textdraws, camera, spectate, spawn effects, dialogs, selection. */
function subscribeLive() {
  const m = window.__publicRunMeter;
  const mp = window.__opensaMp && window.__opensaMp.mp;
  if (!m || !mp || m.subscribed) return { subscribed: m ? m.subscribed : false };
  const slim = (d) => { try { return JSON.parse(JSON.stringify(d, (k, v) => (typeof v === 'string' && v.length > 300 ? v.slice(0, 300) : v))); } catch { return String(d); } };
  const push = (row) => { if (m.events.length < 3000) m.events.push({ t: Date.now(), perf: Math.round(performance.now()), ...row }); };
  mp.onWorldEvent((e) => {
    m.worldTypes[e.type] = (m.worldTypes[e.type] || 0) + 1;
    if ((e.type === 'objectCreate' || e.type === 'objectMaterial') && m.worldHistory.length < 20000) m.worldHistory.push({ t: Date.now(), event: JSON.parse(JSON.stringify(e)) });
    if (e.type === 'objectCreate') m.objects.add(e.data.ObjectID); else if (e.type === 'objectDestroy') m.objects.delete(e.data.ObjectID);
  });
  if (typeof mp.onTextLabel === 'function') mp.onTextLabel((e) => { if (m.labelHistory.length < 20000) m.labelHistory.push({ t: Date.now(), event: JSON.parse(JSON.stringify(e)) }); });
  mp.onTextdraw((e) => {
    if (m.tdHistory.length < 20000) m.tdHistory.push({ t: Date.now(), event: JSON.parse(JSON.stringify(e)) });
    const key = (e.data.PlayerTextDraw ? 'p' : 'g') + e.data.TextDrawID; // same key format as the overlay's data-textdraw-hit
    if (e.type === 'show') {
      m.textdraws.add(key);
      try { m.tdRaw[key] = JSON.parse(JSON.stringify(e.data)); } catch { m.tdRaw[key] = { error: 'unserialisable' }; } // every RPC 134 field, verbatim, in draw (show) order
      m.tdInfo[key] = { text: String(e.data.Text || '').slice(0, 120), style: e.data.Style, selectable: Boolean(e.data.Selectable), model: e.data.Model, x: e.data.Position && e.data.Position.x, y: e.data.Position && e.data.Position.y, size: e.data.TextSize && [e.data.TextSize.x, e.data.TextSize.y], alignment: e.data.Alignment, useBox: e.data.UseBox };
    } else if (e.type === 'hide') { m.textdraws.delete(key); delete m.tdInfo[key]; delete m.tdRaw[key]; } else if (e.type === 'setString') { if (m.tdInfo[key]) m.tdInfo[key].text = String(e.data.Text || '').slice(0, 120); if (m.tdRaw[key]) m.tdRaw[key].Text = e.data.Text; }
  });
  mp.onCamera((e) => push({ kind: 'camera', type: e.type, data: slim(e.data) }));
  mp.onSpectate((e) => push({ kind: 'spectate', type: e.type, data: slim(e.data) }));
  mp.onTextdrawSelect((e) => push({ kind: 'textdrawSelect', type: e.type }));
  mp.onPlayerEffect((e) => push({ kind: 'playerEffect', type: e.kind, data: slim(e) }));
  // RPC 16 PlayerPlaySound, verbatim (the same events playServerSound consumes): a per-id count/first-seen ranking
  // (never dropped) plus a bounded raw event log, for the docs/soundid-* frequency table.
  if (typeof mp.onSound === 'function') mp.onSound((e) => {
    const id = e && e.SoundID;
    if (typeof id !== 'number') return;
    const row = m.sounds[id] || (m.sounds[id] = { soundId: id, count: 0, firstSeenAt: Date.now() });
    row.count++;
    if (m.soundEvents.length < 400) m.soundEvents.push({ t: Date.now(), soundId: id, pos: e.Position ? [e.Position.x, e.Position.y, e.Position.z].map((v) => Math.round(v * 100) / 100) : null });
    else m.soundEventsDropped++;
  });
  mp.onDialog((d) => { m.dialogsTotal = (m.dialogsTotal || 0) + 1; if (m.dialogs.length < 200) m.dialogs.push(d ? { t: Date.now(), id: d.ID, style: d.Style, title: String(d.Title).slice(0, 400), body: String(d.Body).slice(0, 4000), first: String(d.FirstButton).slice(0, 80), second: String(d.SecondButton).slice(0, 80) } : { t: Date.now(), closed: true }); });
  m.subscribed = true;
  return { subscribed: true };
}

/** Light state read used by the progression loop (no meter drain). */
function readState() {
  const out = { hooks: false, errors: [] };
  const safe = (name, fn, fallback = null) => { try { return fn(); } catch (error) { out.errors.push(name + ': ' + String((error && error.message) || error)); return fallback; } };
  const api = window.__opensaMp;
  out.hooks = Boolean(api && api.mp && api.session);
  out.hidden = document.hidden;
  out.focused = document.hasFocus();
  if (!out.hooks) return out;
  const status = safe('session', () => api.session(), {});
  out.connection = status.connection; out.session = status.session; out.detail = status.detail; out.players = status.players;
  out.classInfo = safe('classInfo', () => { const c = api.classInfo(); return c ? { classId: c.classId, model: c.ModelID, team: c.TeamID, selectable: c.Selectable } : null; });
  out.selectingClass = safe('isSelectingClass', () => api.isSelectingClass());
  out.selectingTextdraw = safe('textdrawSelectOf', () => api.mp.textdrawSelectOf() !== null);
  out.dialog = safe('dialog', () => {
    const d = api.mp.currentDialog();
    return d ? { id: d.ID, style: d.Style, title: String(d.Title).slice(0, 400), first: String(d.FirstButton).slice(0, 80), second: String(d.SecondButton).slice(0, 80), body: String(d.Body).slice(0, 4000) } : null;
  });
  out.dialogEventsTotal = window.__publicRunMeter ? window.__publicRunMeter.dialogsTotal || 0 : null; // every dialog show AND close seen so far
  out.inputAvailable = safe('inputAvailable', () => api.inputAvailable());
  const err = document.querySelector('[data-testid="mp-connection-error"]');
  out.uiError = err ? err.textContent.slice(0, 300) : null;
  return out;
}

/** Full 1 Hz sample: drains the meter and reads every available read-only hook. */
function pageSample() {
  const m = window.__publicRunMeter;
  const out = { hookErrors: [] };
  const safe = (name, fn, fallback = null) => { try { return fn(); } catch (error) { out.hookErrors.push(name + ': ' + String((error && error.message) || error)); return fallback; } };
  out.now = performance.now();
  out.hidden = document.hidden;
  out.focused = document.hasFocus();
  if (m) {
    const frames = m.frames; m.frames = [];
    const longTasks = m.longTasks; m.longTasks = [];
    out.frames = frames.map((v) => Math.round(v * 10) / 10);
    out.longTaskDurations = longTasks.map((v) => Math.round(v));
    out.workerCum = { total: m.workerMsgsTotal, byKey: { ...m.workerMsgs }, items: { ...m.workerItems }, posts: { ...m.workerPosts }, workers: m.workers };
    out.liveObjects = m.objects.size;
    out.liveTextdraws = m.textdraws.size;
    out.events = m.events.splice(0);
    out.dialogEvents = m.dialogs.splice(0);
    out.netStatsMsgs = m.netStatsMsgs.splice(0);
    out.soundEvents = m.soundEvents.splice(0);
    out.soundEventsDropped = m.soundEventsDropped;
    out.soundTotals = Object.keys(m.sounds).map((k) => ({ ...m.sounds[k] }));
  }
  out.heap = safe('heap', () => (performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize, limit: performance.memory.jsHeapSizeLimit } : null));
  const api = window.__opensaMp;
  const mp = api && api.mp;
  if (!mp) return out;
  const status = safe('session', () => api.session(), {});
  out.connection = status.connection; out.session = status.session; out.detail = status.detail;
  out.entities = {
    players: safe('playersOf', () => mp.playersOf().length), vehicles: safe('vehiclesOf', () => mp.vehiclesOf().size), actors: safe('actorsOf', () => mp.actorsOf().size),
    textLabels: safe('textLabelsOf', () => mp.textLabelsOf().size), objects: out.liveObjects ?? null, textdraws: out.liveTextdraws ?? null,
  };
  out.streamed = safe('counters', () => ({ streamIn: api.counters.streamIn, streamOut: api.counters.streamOut }));
  out.local = safe('local', () => {
    const c = api.character();
    return { position: c.position.map((v) => Math.round(v * 100) / 100), grounded: c.grounded, health: api.vitals().health, armour: api.vitals().armour, id: mp.localPlayerId(), inputAvailable: api.inputAvailable() };
  });
  out.weapon = safe('weapon', () => api.localWire().weapon);
  out.selfPing = safe('selfPing', () => { const id = mp.localPlayerId(); const row = mp.playersOf().find((p) => p.id === id); return row ? (row.ping === undefined ? null : row.ping) : null; });
  out.selecting = safe('textdrawSelectOf', () => mp.textdrawSelectOf() !== null);
  out.cameraTracked = safe('cameraOf', () => { const c = mp.cameraOf(); return c ? { position: c.position, lookAt: c.lookAt, attachedObject: c.attachedObject, interpolating: Boolean(c.interpolatePosition || c.interpolateLookAt) } : null; });
  out.cameraSnap = safe('cameraSnapshot', () => {
    const s = window.__opensaCamera.snapshot();
    return { position: s.position.map((v) => Math.round(v * 10) / 10), target: s.target.map((v) => Math.round(v * 10) / 10), script: s.script, fov: s.fov, requestedDistance: s.requestedDistance };
  });
  if (out.cameraSnap) { const p = out.cameraSnap.position, t = out.cameraSnap.target; out.cameraDist = Math.round(Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]) * 10) / 10; }
  out.dialog = safe('dialog', () => { const d = mp.currentDialog(); return d ? { id: d.ID, style: d.Style, title: String(d.Title).slice(0, 80) } : null; });
  // destination placement: while it is 'preparing' (source 'spawn') the local position can still be a placeholder
  out.destination = safe('destination', () => { const d = api.destination(); return d ? { state: d.state, source: d.source, target: d.target ? d.target.map((v) => Math.round(v * 10) / 10) : null, generation: d.generation, pending: Array.isArray(d.pendingObjectIds) ? d.pendingObjectIds.length : null, error: d.error } : null; });
  out.pointerLocked = Boolean(document.pointerLockElement);
  return out;
}

/** Heavy one-shot (checkpoints only). */
function pageHeavy() {
  const out = { renderedObjects: null, gpu: null, hardwareConcurrency: navigator.hardwareConcurrency, devicePixelRatio: window.devicePixelRatio };
  try { out.renderedObjects = window.__opensaObjects.snapshot().length; } catch (error) { out.renderedObjects = 'error: ' + String((error && error.message) || error); }
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    out.gpu = gl ? { vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) } : null;
  } catch { /* no WebGL info */ }
  return out;
}

/** Dialog DOM geometry for real clicks plus the visible text (DialogPanel inline styles: maxHeight 70%, minWidth 340px). */
function dialogGeometry() {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
  const panel = [...document.querySelectorAll('div')].find((d) => d.style.maxHeight === '70%' && d.style.minWidth === '340px');
  if (!panel) return null;
  const body = panel.children[1];
  // Two row layouts: LIST renders pointer-cursor row divs directly in the body; TABLIST/TABLIST_HEADERS (hud/dialog-tab-table.tsx) render one
  // <table> (<thead><th scope=col> header cells, <tbody><tr aria-selected><td> rows, the whole <tr> is the click target).
  const table = body ? body.querySelector('table') : null;
  const layout = table ? 'table' : 'list';
  const cellsText = (tr) => [...tr.children].map((c) => c.textContent || '').join('\t');
  const headers = table
    ? [...table.querySelectorAll('thead tr')].map(cellsText).filter((t) => t.trim() !== '')
    : [...(body ? body.children : [])].filter((el) => el.style.cursor !== 'pointer' && (el.textContent || '').trim() !== '').map((el) => el.textContent);
  const rows = table
    ? [...table.querySelectorAll('tbody tr')].map((el, index) => ({ index, text: cellsText(el), rect: rect(el), selected: el.getAttribute('aria-selected') === 'true' || /0\.22/.test(getComputedStyle(el).backgroundColor) }))
    : [...(body ? body.children : [])].filter((el) => el.style.cursor === 'pointer')
      .map((el, index) => ({ index, text: el.textContent, rect: rect(el), selected: /0\.22/.test(getComputedStyle(el).backgroundColor) }));
  const inputs = [...panel.querySelectorAll('input')].map((el) => ({ type: el.type, rect: rect(el) }));
  const buttons = [...panel.querySelectorAll('button')].map((el) => ({ text: el.textContent, rect: rect(el), disabled: el.disabled }));
  return { panel: rect(panel), body: body ? rect(body) : null, layout, headers, selectedIndex: rows.findIndex((r) => r.selected), rows, inputs, buttons, domText: panel.innerText || panel.textContent || '', title: panel.children[0] ? panel.children[0].textContent : '' };
}

/**
 * Scoreboard table (hold Tab): header must read ID|Name|Score|Ping. localId marks our row; null when not shown.
 * The panel prints '-' for every unknown ping (null, 65535, negative, non-finite), so a dash here does not say
 * which; the numeric hook (players()) disambiguates in the predicates. Rows with fewer than 4 cells (the "..."
 * gap row shown before a pinned local row when the list is cut) are not player rows and are skipped.
 */
function scoreboardRead(localId) {
  const table = [...document.querySelectorAll('table')].find((t) => [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim()).join('|') === 'ID|Name|Score|Ping');
  if (!table) return null;
  const rows = [...table.querySelectorAll('tbody tr')].filter((tr) => tr.children.length >= 4).map((tr) => {
    const cells = [...tr.children].map((td) => td.textContent.trim());
    const bg = getComputedStyle(tr).backgroundColor;
    const alpha = /rgba\([^)]*,\s*([\d.]+)\)/.exec(bg);
    return { id: cells[0], name: cells[1], score: cells[2], ping: cells[3], highlighted: Boolean(alpha && Number(alpha[1]) > 0) };
  });
  const byId = rows.find((r) => localId !== null && localId !== undefined && r.id === String(localId)) || null;
  const byHighlight = byId ? null : rows.find((r) => r.highlighted) || null;
  return { rows: rows.length, own: byId || byHighlight, ownBy: byId ? 'id' : byHighlight ? 'highlight' : null, sample: rows.slice(0, 20) };
}

/** Armed weapon: the wire value (existing hook) and the HUD weapon icon label (what the player sees). */
function weaponRead() {
  const out = { wire: null, hud: null };
  try { out.wire = window.__opensaMp.localWire().weapon; } catch { /* not spawned */ }
  const icon = document.querySelector('[data-testid="weapon-icon"]');
  if (icon) { const labelled = icon.querySelector('[aria-label]'); out.hud = labelled ? labelled.getAttribute('aria-label') : null; }
  return out;
}

/**
 * Existing diagnostic hooks, read once: spawnPlacement() (history trimmed to the last 60 rows), __opensaAudio (counts and the rejected
 * stream URLs) and __opensaTextdrawImages (null when absent; a function or an object with snapshot() is called, an object is cloned).
 */
function hookSnapshots() {
  const out = { spawnPlacement: null, audio: null, textdrawImages: null, errors: [] };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  try { const api = window.__opensaMp; if (api && typeof api.spawnPlacement === 'function') { const p = api.spawnPlacement(); if (p && Array.isArray(p.history) && p.history.length > 60) p.history = p.history.slice(-60); out.spawnPlacement = clone(p); } } catch (error) { out.errors.push('spawnPlacement: ' + String((error && error.message) || error)); }
  try { const a = window.__opensaAudio; if (a) out.audio = { counts: clone(a.counts || null), streamsRejected: a.counts ? a.counts.streamsRejected : null, rejectedStreamUrls: clone(a.rejectedStreamUrls || []) }; } catch (error) { out.errors.push('audio: ' + String((error && error.message) || error)); }
  try {
    const t = window.__opensaTextdrawImages;
    if (t) out.textdrawImages = clone(typeof t === 'function' ? t() : typeof t.snapshot === 'function' ? t.snapshot() : t);
  } catch (error) { out.errors.push('textdrawImages: ' + String((error && error.message) || error)); }
  return out;
}

/** Is a menu or the pause overlay on screen? (the menu layer, or a CONTINUE button). Escape must not be sent into either. */
function uiOverlayState() {
  const menuLayer = Boolean(document.querySelector('.sa-menu-layer'));
  const pauseOverlay = [...document.querySelectorAll('button')].some((b) => /^\s*continue\s*$/i.test(b.textContent || ''));
  return { menuLayer, pauseOverlay, open: menuLayer || pauseOverlay };
}

/** Pointer-lock state right now: the locked element's tag (or null) and the focused element's tag. */
function pointerState() {
  const el = document.pointerLockElement;
  return { lockedTag: el ? el.tagName : null, activeTag: document.activeElement ? document.activeElement.tagName : null };
}

/** The app's dialog click diagnostic counters (window.__opensaDialogClicks), cloned; null when the app does not expose them. */
function dialogClicksRead() {
  try { const c = window.__opensaDialogClicks; return c ? JSON.parse(JSON.stringify(c)) : null; } catch { return null; }
}

/** Which element would receive a click at (x, y): the textdraw hit key if any, plus the topmost element. */
function probePoint(point) {
  const el = document.elementFromPoint(point.x, point.y);
  if (!el) return { hitKey: null, tag: null };
  const hit = el.closest('[data-textdraw-hit]');
  const testid = el.closest('[data-testid]');
  const button = el.closest('button');
  return { hitKey: hit ? hit.getAttribute('data-textdraw-hit') : null, tag: el.tagName, className: String(el.className || '').slice(0, 60), insideTestid: testid ? testid.getAttribute('data-testid') : null, insideButton: button ? (button.textContent || '').slice(0, 40) : null };
}

/**
 * Textdraw layer geometry while selection mode shows hit rects: every `[data-textdraw-hit]` rect, the drawn
 * labels (anchor > text div), plain boxes (empty coloured divs) and frames (sprite/model placeholders), plus
 * what a click on each label centre / hit centre would actually reach (`elementFromPoint`).
 */
function textdrawGeometry() {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const centre = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const probe = (p) => {
    const el = document.elementFromPoint(p.x, p.y);
    if (!el) return { hitKey: null, tag: null };
    const hit = el.closest('[data-textdraw-hit]');
    const testid = el.closest('[data-testid]');
    return { hitKey: hit ? hit.getAttribute('data-textdraw-hit') : null, tag: el.tagName, insideTestid: testid ? testid.getAttribute('data-testid') : null };
  };
  const hitEls = [...document.querySelectorAll('[data-textdraw-hit]')];
  const out = { selecting: null, viewport: { width: window.innerWidth, height: window.innerHeight }, hits: [], labels: [], boxes: [], frames: [] };
  try { out.selecting = window.__opensaMp.mp.textdrawSelectOf() !== null; } catch { /* hook absent */ }
  if (hitEls.length === 0) return out;
  const layer = hitEls[0].parentElement;
  out.layer = rect(layer);
  const info = (window.__publicRunMeter && window.__publicRunMeter.tdInfo) || {};
  out.hits = hitEls.map((el) => { const key = el.getAttribute('data-textdraw-hit'); const r = rect(el); return { key, rect: r, centreReaches: probe(centre(r)), info: info[key] || null }; });
  for (const child of layer.children) {
    if (child.hasAttribute('data-textdraw-hit')) continue;
    const text = (child.textContent || '').trim();
    const inner = child.firstElementChild;
    if (child.children.length === 0 && text === '') out.boxes.push({ bg: getComputedStyle(child).backgroundColor, rect: rect(child) });
    else if (inner && inner.tagName === 'DIV') { const r = rect(inner); out.labels.push({ text, rect: r, centreReaches: probe(centre(r)) }); } else out.frames.push({ text, rect: rect(child), centreReaches: probe(centre(rect(child))) });
  }
  return out;
}

/** Every textdraw currently shown, with the raw RPC 134 fields as the session delivered them (full Text), in show order. */
function textdrawRawRead() {
  const m = window.__publicRunMeter;
  const raw = (m && m.tdRaw) || {};
  return { count: Object.keys(raw).length, draws: Object.keys(raw).map((key) => ({ key, ...raw[key] })), viewport: { width: window.innerWidth, height: window.innerHeight } };
}

/**
 * The textdraw overlay root (inline style: absolute, overflow hidden, pointer-events none, user-select none, the one
 * with the most children) and what it contains right now: every child with its tag, kind (hit/box/label/frame/other),
 * rect, text, computed background and the inline style fields that position it. Works with or without selection mode.
 */
function textdrawLayerDump() {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const candidates = [...document.querySelectorAll('div')].filter((d) => d.style.position === 'absolute' && d.style.overflow === 'hidden' && d.style.pointerEvents === 'none' && d.style.userSelect === 'none');
  if (candidates.length === 0) return { found: false, candidates: 0 };
  const layer = candidates.sort((a, b) => b.children.length - a.children.length)[0];
  const keep = (el) => { const st = el.style; return { left: st.left, top: st.top, width: st.width, height: st.height, transform: st.transform, color: st.color, backgroundColor: st.backgroundColor, fontSize: st.fontSize, lineHeight: st.lineHeight, fontFamily: st.fontFamily, textAlign: st.textAlign, whiteSpace: st.whiteSpace }; };
  const children = [...layer.children].slice(0, 400).map((child, index) => {
    const text = child.textContent || '';
    const inner = child.firstElementChild;
    const base = { index, tag: child.tagName, rect: rect(child), style: keep(child), computedBackground: getComputedStyle(child).backgroundColor };
    if (child.hasAttribute('data-textdraw-hit')) return { ...base, kind: 'hit', key: child.getAttribute('data-textdraw-hit') };
    if (child.children.length === 0 && text.trim() === '') return { ...base, kind: 'box' };
    if (inner && inner.tagName === 'DIV') return { ...base, kind: 'label', text, textRect: rect(inner), textStyle: keep(inner), childCount: child.children.length };
    return { ...base, kind: 'frame', text };
  });
  return { found: true, candidates: candidates.length, layerRect: rect(layer), layerStyle: keep(layer), childCount: layer.children.length, children, viewport: { width: window.innerWidth, height: window.innerHeight } };
}

/** Chat state: is the chat input focused, and the last n chat lines. */
function chatState(n) {
  const active = document.activeElement;
  const panel = document.querySelector('[data-testid="mp-chat-panel"]');
  const log = panel ? panel.querySelector('.sa-mp-chat-log') : null;
  return {
    activeTag: active ? active.tagName : null,
    chatFocused: Boolean(active && panel && panel.contains(active)),
    lines: log ? [...log.children].slice(-(n || 10)).map((el) => el.textContent) : null,
    captureButtonVisible: Boolean(document.querySelector('.sa-capture')),
    pointerLocked: Boolean(document.pointerLockElement),
  };
}

/** Is the focused element a password input inside the dialog panel, and how many characters does it hold? */
function passwordFieldState() {
  const el = document.activeElement;
  const panel = [...document.querySelectorAll('div')].find((d) => d.style.maxHeight === '70%' && d.style.minWidth === '340px');
  const isField = Boolean(el && el.tagName === 'INPUT' && el.type === 'password' && panel && panel.contains(el));
  return { focusedIsPassword: isField, length: isField ? el.value.length : null, activeTag: el ? el.tagName : null };
}

/** Registration chains: the focused input inside the dialog panel (any type: style 1 is plain text, style 3 is masked) and how many characters it holds. Never returns the value. */
function inputFieldState() {
  const el = document.activeElement;
  const panel = [...document.querySelectorAll('div')].find((d) => d.style.maxHeight === '70%' && d.style.minWidth === '340px');
  const isField = Boolean(el && el.tagName === 'INPUT' && panel && panel.contains(el));
  return { focusedIsInput: isField, type: isField ? el.type : null, length: isField ? el.value.length : null, activeTag: el ? el.tagName : null };
}

/** Local skin id from the players() hook (RemotePlayer.skin) for before/after /skins checks. */
function localSkin() {
  try {
    const api = window.__opensaMp; const id = api.mp.localPlayerId(); const row = api.mp.playersOf().find((p) => p.id === id);
    return row && row.skin !== undefined ? row.skin : null;
  } catch { return null; }
}

/** Local position/health without draining the meter (pageSample drains camera events). */
function localPosition() {
  try { const api = window.__opensaMp; return { position: api.character().position.map((v) => Math.round(v * 100) / 100), health: api.vitals().health }; } catch { return null; }
}

/** Visible text of the HUD/overlay (for glyph-remap and Cyrillic checks of non-dialog text). */
function hudText() {
  return document.body.innerText.replace(/\s+/g, ' ').slice(0, 1500);
}

module.exports = { installMeter, subscribeLive, readState, pageSample, pageHeavy, dialogGeometry, scoreboardRead, weaponRead, probePoint, textdrawGeometry, chatState, uiOverlayState, hookSnapshots, pointerState, dialogClicksRead, textdrawRawRead, textdrawLayerDump, passwordFieldState, inputFieldState, localSkin, localPosition, hudText };
