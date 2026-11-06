/**
 * O2 browser regression proof against the running local stack.
 * After the sequential scoreboard/vehicles2 proofs finish, start the walker
 * FIRST in a separate terminal (from samp-web/):
 *   node --import tsx scripts/verify-walker.ts o2finalwalk 300
 * Then run the browser verifier:
 *   node scripts/verify-o2-browser.cjs | tee /tmp/o2-browser-proof.log
 *
 * Requires the sibling opensa-main Playwright installation and local services
 * on ports 5173, 3001, 8765, and 7777. OPENSA_BROWSER_EXECUTABLE optionally
 * selects a browser; otherwise use installed macOS Brave or Playwright's default.
 * Set O2_WALKER_NAME when using a different walker nickname.
 * Writes /tmp/o2-browser-proof.json and /tmp/o2-browser-proof.png; failures
 * also capture /tmp/o2-browser-failure.png. Server logs remain the RPC oracle.
 */
const path = require("node:path");
const { chromium } = require(
  path.join(__dirname, "../../opensa-main/node_modules/playwright"),
);
const fs = require("node:fs");
const assert = require("node:assert/strict");
const result = {
  startedAt: new Date().toISOString(),
  samples: [],
  commands: [],
};
const out = (value) => console.log(JSON.stringify(value));
const walkerName = process.env.O2_WALKER_NAME || "o2finalwalk";
const bravePath =
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const executablePath =
  process.env.OPENSA_BROWSER_EXECUTABLE ||
  (fs.existsSync(bravePath) ? bravePath : undefined);
(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => out({ pageerror: e.message }));
  const sample = async (tag) => {
    const t = Date.now();
    const data = await page.evaluate(() => ({
      session: window.__opensaMp?.session(),
      counters: window.__opensaMp?.counters,
      spawn: window.__opensaMp?.mp.classSpawnOf(),
      seating: window.__opensaMp?.localSeating(),
      hold: window.__opensaMp?.spawnHold(),
      players: window.__opensaMp?.players(),
      rigs: window.__opensaRigs?.snapshot(),
      entities: window.__opensaMarkers?.entityRoot.children.map((x) => ({
        name: x.name,
        children: x.children.length,
        pos: x.position.toArray(),
      })),
      hidden: document.hidden,
    }));
    const row = {
      tag,
      at: new Date().toISOString(),
      latencyMs: Date.now() - t,
      ...data,
    };
    result.samples.push(row);
    out(row);
    return row;
  };
  const command = async (text) => {
    const chat = page.locator("input").filter({ visible: true }).last();
    await chat.fill(text);
    await chat.press("Enter");
    result.commands.push({ text, at: new Date().toISOString() });
    out({ command: text });
    await page.waitForTimeout(800);
  };
  try {
    await page.goto("http://localhost:5173");
    await page.evaluate(() =>
      [...document.querySelectorAll("button")]
        .find((x) => x.textContent.includes("Run Extended SA"))
        .click(),
    );
    await page.waitForTimeout(500);
    await page.evaluate(() =>
      [...document.querySelectorAll("button")]
        .find((x) => x.textContent.trim() === "OK")
        ?.click(),
    );
    await page.waitForFunction(() => !!window.__opensaMp, null, {
      timeout: 90000,
    });
    out({ booted: true });
    await page.evaluate(
      (nick) => {
        const input = document.querySelector('input[placeholder="nickname"]');
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set.call(input, nick);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      `o2vp${Date.now().toString().slice(-6)}`,
    );
    await page.waitForTimeout(200);
    await page.evaluate(() =>
      [...document.querySelectorAll("button")]
        .find((x) => x.textContent.trim() === "Connect")
        .click(),
    );
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("button")].some(
          (x) => x.textContent.trim() === "SPAWN",
        ),
      null,
      { timeout: 30000 },
    );
    await page.evaluate(() =>
      [...document.querySelectorAll("button")]
        .find((x) => x.textContent.trim() === "SPAWN")
        .click(),
    );
    await page.waitForFunction(
      () => window.__opensaMp?.session()?.session === "spawned",
      null,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      (name) =>
        window.__opensaRigs
          ?.snapshot()
          .players.some(
            (x) => x.name === name && x.hasRig && x.clip === "walk_civi",
          ),
      walkerName,
      { timeout: 20000 },
    );
    await page.waitForTimeout(1500);
    const first = await sample("spawned");
    const walker = first.players.find((x) => x.name === walkerName);
    assert.ok(walker, "walker missing from player pool");
    const rig1 = first.rigs.players.find((x) => x.id === walker.id);
    assert.ok(rig1?.hasRig, "walker rig not attached");
    assert.equal(rig1.clip, "walk_civi");
    assert.equal(rig1.source, "locomotion");
    assert.ok(
      first.entities.some((x) => x.name.includes(walkerName)),
      "remote entity missing",
    );
    await page.waitForTimeout(1500);
    const second = await sample("clock-second-poll");
    assert.ok(
      second.rigs.players.find((x) => x.id === walker.id).rigClockMs >
        rig1.rigClockMs,
      "rig clock did not advance",
    );
    const t = Date.now();
    const value = await page.evaluate(() => 1 + 1);
    result.responsiveness = { value, latencyMs: Date.now() - t };
    out(result.responsiveness);
    assert.ok(result.responsiveness.latencyMs < 1000);
    await command("/pedanim");
    const animated = await sample("pedanim");
    assert.equal(
      animated.rigs.players.find((x) => x.id === walker.id).clip,
      "handsup",
    );
    assert.equal(
      animated.rigs.players.find((x) => x.id === walker.id).source,
      "scripted",
    );
    await command("/pedanimc");
    const cleared = await sample("pedanimc");
    assert.equal(
      cleared.rigs.players.find((x) => x.id === walker.id).source,
      "locomotion",
    );
    await command("/actor");
    await page.waitForTimeout(2000);
    const actor = await sample("actor");
    assert.ok(
      actor.rigs.actors.some((x) => x.hasRig),
      "actor rig not attached",
    );
    await command("/actanim2");
    const actorAnimated = await sample("actanim2");
    assert.ok(
      actorAnimated.rigs.actors.some(
        (x) => x.hasRig && x.clip === "handsup" && x.source === "scripted",
      ),
    );
    await command("/camoff");
    await page.screenshot({ path: "/tmp/o2-browser-proof.png" });
    result.completed = true;
  } catch (e) {
    result.error = e.stack;
    out({ error: e.message });
    await sample("failure").catch(() => {});
    await page
      .screenshot({ path: "/tmp/o2-browser-failure.png", timeout: 5000 })
      .catch(() => {});
  } finally {
    fs.writeFileSync(
      "/tmp/o2-browser-proof.json",
      JSON.stringify(result, null, 2),
    );
    await browser.close();
    process.exitCode = result.completed ? 0 : 1;
  }
})();
