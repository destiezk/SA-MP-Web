'use strict';
// Offline browser integration for the harness's DOM reader + Next decision. This mock page
// proves a real browser click on the selected quad, not a game-client RPC or server response.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(path.resolve(__dirname, '../../opensa-main/node_modules/playwright'));
const PG = require('./verify-public-run-page.cjs');
const P = require('./verify-public-run-predicates.cjs');

test('visible separate Next label selects and clicks its sprite quad, not the scrollbar', async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.route('**/*', (route) => route.abort());
    await page.setContent(`<div id="layer" style="position:relative;width:800px;height:600px">
      <div style="position:absolute;left:120px;top:100px;pointer-events:none"><div>Next</div></div>
      <div data-textdraw-hit="p42" style="position:absolute;left:100px;top:90px;width:100px;height:40px"></div>
      <div data-textdraw-hit="p27" style="position:absolute;left:500px;top:90px;width:20px;height:20px"></div>
      </div>`);
    await page.evaluate(() => {
      window.__opensaMp = { mp: { textdrawSelectOf: () => ({}) } };
      window.__publicRunMeter = { tdInfo: {
        p42: { text: 'ld_plan:tvbase', style: 4, selectable: true },
        p27: { text: 'LD_POOL:ball', style: 4, selectable: true },
      } };
      window.clicked = [];
      document.querySelectorAll('[data-textdraw-hit]').forEach((el) => el.addEventListener('click', () => window.clicked.push(el.dataset.textdrawHit)));
    });
    const geo = await page.evaluate(PG.textdrawGeometry);
    const raw = [
      { key: 'p42', rawText: 'ld_plan:tvbase', selectable: true, position: { x: 50, y: 45 }, textSize: { x: 50, y: 20 } },
      { key: 'p27', rawText: 'LD_POOL:ball', selectable: true, position: { x: 250, y: 45 }, textSize: { x: 10, y: 10 } },
      { key: 'p43', rawText: 'Next', selectable: false, position: { x: 60, y: 50 } },
    ];
    const re = /^\s*(next|>>|>)\s*$/i;
    const sprite = P.pickSpriteButton(geo.hits, raw, re);
    const target = P.selectNextTextdraw(geo.labels, sprite, re);
    assert.equal(geo.labels[0].text, 'Next');
    assert.equal(target.kind, 'sprite');
    assert.equal(target.pick.hit.key, 'p42');
    const r = target.pick.hit.rect;
    const point = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    assert.equal((await page.evaluate(PG.probePoint, point)).hitKey, 'p42');
    await page.mouse.click(point.x, point.y);
    assert.deepEqual(await page.evaluate(() => window.clicked), ['p42']);
  } finally { await browser.close(); }
});
