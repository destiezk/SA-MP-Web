/** ER7/8/9 local browser gate: object roots, animated bones, remote lifecycle and physical riders.
 * Requires compiled derby attachment/rider commands and the ordinary local stack. No asset rebuild.
 * Run from samp-web: node scripts/verify-attachments-browser.cjs
 * OPENSA_PROOF_URL / OPENSA_BROWSER_EXECUTABLE / ENGINE_PROOF_OUTPUT_DIR override defaults.
 * Starts a bounded local attachment-peer.ts helper and shuts it down in finally. Run server proofs sequentially.
 */
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
const { chromium } = require(
  path.join(root, "opensa-main/node_modules/playwright"),
);
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: node scripts/verify-attachments-browser.cjs");
  console.log(
    "Requires compiled local derby, OpenSA :5173, assets :3001 and bridge :8765; starts one bounded peer.",
  );
  console.log(
    "Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.",
  );
  process.exit(0);
}
if (process.argv.length > 2)
  throw new Error("Unexpected arguments; use --help");
const appUrl = process.env.OPENSA_PROOF_URL || "http://localhost:5173";
if (!["http:", "https:"].includes(new URL(appUrl).protocol))
  throw new Error("OPENSA_PROOF_URL must use http: or https:");
const dir = process.env.ENGINE_PROOF_OUTPUT_DIR || "/tmp/attachments-browser";
fs.mkdirSync(dir, { recursive: true });
const result = {
  startedAt: new Date().toISOString(),
  commands: [],
  samples: [],
  errors: [],
};
const out = (value) => console.log(JSON.stringify(value));
const save = () =>
  fs.writeFileSync(
    path.join(dir, "proof.json"),
    JSON.stringify(result, null, 2),
  );
(async () => {
  let browser = null,
    peer = null,
    peerLog = null,
    peerClosed = false,
    peerFailure = null;
  try {
    peerLog = fs.createWriteStream(path.join(dir, "peer.log"));
    peerLog.on("error", (error) => {
      peerFailure = error;
    });
    peer = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        path.join(__dirname, "attachment-peer.ts"),
        "erbonepeer" + Date.now().toString().slice(-5),
        "180",
      ],
      { cwd: path.join(root, "samp-web"), stdio: ["ignore", "pipe", "pipe"] },
    );
    peer.on("error", (error) => {
      peerFailure = error;
    });
    peer.on("close", (code, signal) => {
      peerClosed = true;
      result.peerExit = { code, signal };
    });
    const peerAlive = () => {
      if (peerFailure) throw peerFailure;
      if (peerClosed || peer.exitCode !== null || peer.signalCode !== null)
        throw new Error(
          "attachment peer exited before proof completion: " +
            JSON.stringify(result.peerExit),
        );
    };
    let peerText = "";
    peer.stdout.on("data", (data) => {
      peerText = (peerText + data.toString()).slice(-65536);
      peerLog.write(data);
    });
    peer.stderr.on("data", (data) => peerLog.write(data));
    const brave =
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
    browser = await chromium.launch({
      executablePath:
        process.env.OPENSA_BROWSER_EXECUTABLE ||
        (fs.existsSync(brave) ? brave : undefined),
      headless: true,
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => {
      result.errors.push(error.message);
      out({ pageerror: error.message, stack: error.stack });
    });
    const wait = (fn) => page.waitForFunction(fn, null, { timeout: 30000 });
    const click = (text) =>
      page.evaluate(
        (text) =>
          [...document.querySelectorAll("button")]
            .find(
              (b) => b.textContent.trim().toLowerCase() === text.toLowerCase(),
            )
            ?.click(),
        text,
      );
    const command = async (text) => {
      peerAlive();
      await page.locator('input[placeholder^="chat"]').fill(text);
      await page.locator('input[placeholder^="chat"]').press("Enter");
      result.commands.push({ text, at: new Date().toISOString() });
      await page.waitForTimeout(300);
    };
    const sample = async (tag) => {
      const data = await page.evaluate(() => ({
        objects: window.__opensaObjects.snapshot(),
        bones: window.__opensaPlayerAttachments.snapshot(),
        world: window.__opensaWorld.snapshot(),
        radar: window.__opensaRadar.snapshot(),
        session: window.__opensaMp.session(),
        localId: window.__opensaMp.mp.localPlayerId(),
        players: window.__opensaMp.players(),
        rigs: window.__opensaRigs.snapshot(),
      }));
      const row = { tag, at: new Date().toISOString(), ...data };
      result.samples.push(row);
      out(row);
      save();
      return row;
    };
    const shot = async (name) => {
      await page.evaluate(() =>
        document.querySelector('button[aria-label="Dismiss"]')?.click(),
      );
      await page.waitForTimeout(700);
      await page.screenshot({
        path: path.join(dir, name + ".png"),
        style: ".sa-capture{visibility:hidden!important}",
      });
    };
    const walk = async (ms, key = "w") => {
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.down(key);
      await page.waitForTimeout(ms);
      await page.keyboard.up(key);
      await page.waitForTimeout(200);
    };
    const assertBones = (checked, localCount, remoteCount) => {
      assert.equal(
        checked.boneErrors.filter((row) => row.playerId === result.localId)
          .length,
        localCount,
        "local bone verifier count",
      );
      assert.equal(
        checked.boneErrors.filter((row) => row.playerId === result.peer.id)
          .length,
        remoteCount,
        "peer bone verifier count",
      );
      assert.equal(
        checked.boneErrors.length,
        localCount + remoteCount,
        "unexpected or skipped bone verifications",
      );
      assert.ok(
        checked.boneErrors.every(
          (row) => Number.isFinite(row.error) && row.error < 1e-4,
        ),
        "bone world matrices differ from independently composed matrices",
      );
    };
    const assertExternal = (checked, minimum) => {
      const values = Object.entries(checked.errors).filter(([key]) =>
        key.startsWith("external:"),
      );
      assert.ok(
        values.length >= minimum,
        "external attachment verifier must observe targets",
      );
      assert.ok(
        values.every(([, error]) => Number.isFinite(error) && error < 1e-4),
        "external root matrix differs",
      );
    };
    const matrices = async () =>
      page.evaluate(() => {
        const cam = window.__opensaMarkers.camera,
          M = cam.projectionMatrix.constructor,
          V = cam.position.constructor,
          Q = cam.quaternion.constructor,
          E = cam.rotation.constructor;
        const objects = window.__opensaObjects.snapshot();
        const nativeRoot = window.__opensaObjects.root;
        nativeRoot.updateWorldMatrix(true, true);
        const node = (id) => {
          const object = nativeRoot.children.find(
            (o) => o.name === `ServerObject:${id}`,
          );
          if (!object) throw new Error("Missing rendered object " + id);
          object.updateWorldMatrix(true, false);
          return object;
        };
        const local = (offset, rotation = [0, 0, 0], scale = [1, 1, 1]) =>
          new M().compose(
            new V(...offset),
            new Q().setFromEuler(
              new E(...rotation.map((r) => (r * Math.PI) / 180), "ZXY"),
            ),
            new V(...scale),
          );
        const error = (a, b) =>
          Math.max(...a.elements.map((x, i) => Math.abs(x - b.elements[i])));
        const parent = objects.find(
          (o) =>
            o.modelId === 1365 && o.position.x > 2530 && o.position.x < 2550,
        );
        const child = objects.find(
          (o) => o.modelId === 1502 && o.attachment.syncRotation,
        );
        const fixed = objects.find(
          (o) => o.modelId === 1502 && !o.attachment.syncRotation,
        );
        const nested = objects.find(
          (o) => o.modelId === 18646 && o.attachment.type === 2,
        );
        const errors = {};
        if (parent && child) {
          errors.child = error(
            node(child.id).matrix,
            new M().multiplyMatrices(
              node(parent.id).matrix,
              local([0, 2, 1], [0, 0, 30]),
            ),
          );
        }
        if (nested && child) {
          errors.nested = error(
            node(nested.id).matrix,
            new M().multiplyMatrices(node(child.id).matrix, local([0.5, 0, 2])),
          );
        }
        if (fixed) {
          errors.fixedRotation = node(fixed.id).quaternion.toArray();
        }
        for (const obj of objects.filter(
          (o) =>
            [1, 3].includes(o.attachment.type) &&
            o.attachment.status === "resolved",
        )) {
          const target =
            obj.attachment.type === 1
              ? window.__opensaObjects.vehicleRootOf(obj.attachment.targetId)
              : window.__opensaPlayerAttachments.playerRootOf(
                  obj.attachment.targetId,
                );
          if (!target)
            throw new Error("Resolved attachment lacks target " + obj.id);
          target.updateWorldMatrix(true, false);
          const targetNative = new M()
            .copy(nativeRoot.matrixWorld)
            .invert()
            .multiply(target.matrixWorld);
          errors[`external:${obj.id}`] = error(
            node(obj.id).matrix,
            new M().multiplyMatrices(
              targetNative,
              local(obj.attachment.type === 1 ? [0, 1, 1.5] : [1.5, 0, 0.6]),
            ),
          );
        }
        const tagFor = { 2: 5, 5: 34, 6: 24 };
        const boneErrors = [];
        for (const a of window.__opensaPlayerAttachments
          .snapshot()
          .filter((a) => a.status === "ready")) {
          const ped = window.__opensaPlayerAttachments.playerRootOf(a.playerId);
          let bone = null;
          ped?.traverse((n) => {
            if (n.isBone && n.userData.hanimId === tagFor[a.boneId]) bone = n;
          });
          if (!bone)
            throw new Error(
              "Ready attachment lacks actual HAnim bone " +
                a.playerId +
                ":" +
                a.index,
            );
          bone.updateWorldMatrix(true, false);
          const expected = new M()
            .copy(nativeRoot.matrixWorld)
            .invert()
            .multiply(bone.matrixWorld)
            .multiply(
              local(
                a.index === 8 ? [0.07, 0, 0] : [0, 0, 0],
                [0, 0, 0],
                a.index === 8 ? [1, 1, 1] : [1.2, 1.2, 1.2],
              ),
            );
          boneErrors.push({
            playerId: a.playerId,
            index: a.index,
            error: error(new M().fromArray(a.matrix), expected),
          });
        }
        return { errors, boneErrors };
      });
    try {
      const start = Date.now();
      await page.goto(process.env.OPENSA_PROOF_URL || "http://localhost:5173");
      await page.evaluate(() =>
        [...document.querySelectorAll("button")]
          .find((b) => b.textContent.includes("Run Extended SA"))
          .click(),
      );
      await page.waitForTimeout(500);
      await click("OK");
      await page.waitForFunction(
        () => !!window.__opensaPlayerAttachments && !!window.__opensaObjects,
        null,
        { timeout: 180000 },
      );
      result.startupMs = Date.now() - start;
      const peerDeadline = Date.now() + 15000;
      while (!peerText.includes("READY ")) {
        peerAlive();
        if (Date.now() > peerDeadline)
          throw new Error("attachment peer did not become ready");
        await page.waitForTimeout(100);
      }
      result.peer = JSON.parse(peerText.match(/READY (\{[^\n]+\})/)[1]);
      assert.ok(
        Number.isInteger(result.peer.id),
        "peer READY must include PlayerID",
      );
      peerAlive();
      await page.locator('input[placeholder="nickname"]').fill(
        "erattach" + Date.now().toString().slice(-5),
      );
      await page.waitForTimeout(100);
      await click("Connect");
      await wait(() =>
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent.trim() === "SPAWN",
        ),
      );
      await click("SPAWN");
      await wait(() => window.__opensaMp.session().session === "spawned");
      await command("/erint0");
      await wait(
        () => Math.abs(window.__opensaRadar.snapshot().origin.x - 2495) < 2,
      );
      await command("/erbones");
      await command("/errootattach");
      await wait(() => {
        const id = window.__opensaMp.mp.localPlayerId();
        return (
          window.__opensaPlayerAttachments
            .snapshot()
            .filter((a) => a.playerId === id && a.status === "ready").length ===
          2
        );
      });
      await wait(
        () =>
          window.__opensaPlayerAttachments
            .snapshot()
            .filter(
              (a) =>
                a.playerId !== window.__opensaMp.mp.localPlayerId() &&
                a.status === "ready",
            ).length >= 2,
      );
      const local = await sample("local-and-remote-bones");
      result.localId = local.localId;
      assert.ok(
        local.objects.some(
          (o) =>
            o.attachment.type === 3 &&
            o.attachment.status === "resolved" &&
            o.collision.bodies === 0,
        ),
      );
      let checked = await matrices();
      assertBones(checked, 2, 2);
      assertExternal(checked, 1);
      await shot("local-remote-bones");
      await walk(500);
      const walked = await sample("local-bones-while-walking");
      assert.ok(
        Math.hypot(
          walked.radar.origin.x - local.radar.origin.x,
          walked.radar.origin.y - local.radar.origin.y,
        ) > 0.3,
      );
      checked = await matrices();
      assertBones(checked, 2, 2);
      await command("/erbonereplace");
      await wait(() =>
        window.__opensaPlayerAttachments
          .snapshot()
          .some(
            (a) =>
              a.playerId === window.__opensaMp.mp.localPlayerId() &&
              a.index === 9 &&
              a.modelId === 18633 &&
              a.boneId === 5 &&
              a.status === "ready",
          ),
      );
      checked = await matrices();
      assertBones(checked, 2, 2);
      await sample("replace-right-with-left-hand");
      await command("/erboneoff");
      await wait(
        () =>
          !window.__opensaPlayerAttachments
            .snapshot()
            .some((a) => a.playerId === window.__opensaMp.mp.localPlayerId()),
      );
      await command("/errootpeer");
      await wait(() =>
        window.__opensaObjects
          .snapshot()
          .some(
            (o) =>
              o.attachment.type === 3 &&
              o.attachment.targetId !== window.__opensaMp.mp.localPlayerId() &&
              o.attachment.status === "resolved",
          ),
      );
      const peerModelBefore = await page.evaluate(
        (id) =>
          window.__opensaPlayerAttachments
            .playerRootOf(id)
            ?.children.find((child) =>
              child.getObjectByProperty("type", "SkinnedMesh"),
            )?.uuid ?? null,
        result.peer.id,
      );
      assert.ok(
        peerModelBefore,
        "peer rig model must exist before skin change",
      );
      await command("/erpeerskin");
      await page.waitForFunction(
        ({ id, before }) => {
          const info = window.__opensaMp.players().find((player) => player.id === id);
          const rig = window.__opensaRigs
            .snapshot()
            .players.find((row) => row.id === id);
          const model = window.__opensaPlayerAttachments
            .playerRootOf(id)
            ?.children.find((child) =>
              child.getObjectByProperty("type", "SkinnedMesh"),
            );
          return (
            info?.skin === 300 &&
            rig?.hasRig &&
            rig.rigClockMs > 0 &&
            model &&
            model.uuid !== before
          );
        },
        { id: result.peer.id, before: peerModelBefore },
        { timeout: 30000 },
      );
      checked = await matrices();
      assertBones(checked, 0, 2);
      const skinReplacement = await sample("remote-skin-replacement");
      await shot("remote-skin-300");
      const peerRootBeforeOut = skinReplacement.objects.find(
        (o) =>
          o.attachment.type === 3 &&
          o.attachment.targetId === result.peer.id &&
          o.attachment.status === "resolved",
      );
      assert.ok(
        peerRootBeforeOut,
        "remote root attachment must be resolved before stream-out",
      );
      await command("/erpeerout");
      await page.waitForFunction(
        (id) =>
          !window.__opensaRigs
            .snapshot()
            .players.some((row) => row.id === id) &&
          !window.__opensaPlayerAttachments
            .snapshot()
            .some((a) => a.playerId === id && a.visible),
        result.peer.id,
        { timeout: 30000 },
      );
      const absent = await sample("remote-stream-out");
      assert.equal(
        absent.bones.filter((a) => a.playerId === result.peer.id).length,
        2,
        "remote bone slots must survive stream-out",
      );
      assert.ok(
        !absent.bones.some((a) => a.playerId === result.peer.id && a.visible),
      );
      const streamedRoot = absent.objects.find(
        (o) => o.id === peerRootBeforeOut.id,
      );
      assert.ok(
        !streamedRoot ||
          (streamedRoot.attachment.status === "missing-target" &&
            streamedRoot.collision.bodies === 0),
        "stream-out must remove or hide the root attachment",
      );
      result.remoteRootStreamOut = streamedRoot
        ? "missing-target"
        : "server-destroyed";
      await command("/erpeerin");
      await page.waitForFunction(
        (id) =>
          window.__opensaPlayerAttachments
            .snapshot()
            .filter((a) => a.playerId === id && a.status === "ready").length ===
            2 &&
          window.__opensaRigs
            .snapshot()
            .players.some((row) => row.id === id && row.hasRig),
        result.peer.id,
        { timeout: 30000 },
      );
      const rootRecreated = await page.evaluate(
        (id) =>
          window.__opensaObjects
            .snapshot()
            .some(
              (o) =>
                o.attachment.type === 3 &&
                o.attachment.targetId === id &&
                o.attachment.status === "resolved",
            ),
        result.peer.id,
      );
      if (!rootRecreated) {
        await command("/errootpeer");
        result.remoteRootRebind = "explicit-command";
      } else result.remoteRootRebind = "server-restream";
      await page.waitForFunction(
        (id) =>
          window.__opensaObjects
            .snapshot()
            .some(
              (o) =>
                o.attachment.type === 3 &&
                o.attachment.targetId === id &&
                o.attachment.status === "resolved",
            ),
        result.peer.id,
        { timeout: 30000 },
      );
      checked = await matrices();
      assertBones(checked, 0, 2);
      assertExternal(checked, 1);
      await sample("remote-reentry");
      await command("/erattach");
      await wait(
        () =>
          window.__opensaObjects
            .snapshot()
            .filter(
              (o) =>
                o.attachment.type === 2 && o.attachment.status === "resolved",
            ).length === 3,
      );
      let graph = await matrices();
      assert.ok(graph.errors.child < 1e-4 && graph.errors.nested < 1e-4);
      const frozen = graph.errors.fixedRotation;
      await shot("object-graph-before");
      await command("/erattachmove");
      await page.waitForTimeout(2100);
      graph = await matrices();
      assert.ok(graph.errors.child < 1e-4 && graph.errors.nested < 1e-4);
      assert.ok(
        Math.max(
          ...frozen.map((v, i) => Math.abs(v - graph.errors.fixedRotation[i])),
        ) < 1e-5,
      );
      const moved = await sample("object-graph-move-rotation");
      assert.ok(
        moved.objects.some(
          (o) => o.modelId === 1365 && Math.abs(o.position.x - 2544) < 0.05,
        ),
      );
      await shot("object-graph-after");
      await command("/erattachhide");
      await wait(() => {
        const children = window.__opensaObjects.snapshot().filter((o) => o.attachment.type === 2);
        return children.length === 3 && children.every((o) => o.attachment.status === "missing-target" && o.collision.bodies === 0);
      });
      await sample("missing-parent-hides-children");
      await command("/erattachreturn");
      await wait(
        () =>
          window.__opensaObjects
            .snapshot()
            .filter(
              (o) =>
                o.attachment.type === 2 && o.attachment.status === "resolved",
            ).length === 3,
      );
      graph = await matrices();
      assert.ok(graph.errors.child < 1e-4 && graph.errors.nested < 1e-4);
      await sample("parent-id-reuse-rebind");
      await command("/ervehattach");
      await wait(() =>
        window.__opensaObjects
          .snapshot()
          .some(
            (o) =>
              o.attachment.type === 1 && o.attachment.status === "resolved",
          ),
      );
      await command("/ervehmove");
      await page.waitForTimeout(800);
      checked = await matrices();
      assertExternal(checked, 1);
      await sample("vehicle-root-follows-transform");
      await shot("vehicle-attachment");
      await command("/erattachclear");
      await command("/erride");
      await wait(() =>
        window.__opensaObjects
          .snapshot()
          .some((o) => o.modelId === 19379 && o.collision.status === "ready"),
      );
      await page.waitForTimeout(1000);
      const ride = await sample("rider-initial");
      assert.ok(ride.radar.origin.z > 35.8 && ride.radar.origin.z < 36.4);
      await command("/erridex");
      await page.waitForTimeout(2100);
      const translated = await sample("idle-rider-translation");
      assert.ok(
        Math.abs(translated.radar.origin.x - ride.radar.origin.x - 4) < 0.3,
      );
      assert.ok(
        Math.abs(translated.radar.origin.y - ride.radar.origin.y) < 0.2,
      );
      await shot("rider-translated");
      await command("/errideup");
      await page.waitForTimeout(2100);
      const lifted = await sample("idle-rider-elevator");
      assert.ok(
        Math.abs(lifted.radar.origin.z - translated.radar.origin.z - 3) < 0.3,
      );
      await command("/erriderot");
      await page.waitForTimeout(2300);
      const rotated = await sample("off-centre-rider-yaw");
      assert.ok(
        Math.abs(rotated.radar.origin.x - 2568.1) < 0.35 &&
          Math.abs(rotated.radar.origin.y + 1673) < 0.35,
      );
      await shot("rider-rotated");
      await command("/erridetele");
      await page.waitForTimeout(400);
      const tele = await sample("platform-teleport-does-not-fling");
      assert.ok(Math.abs(tele.radar.origin.x - rotated.radar.origin.x) < 1);
      assert.ok(tele.radar.origin.z < rotated.radar.origin.z - 0.3);
      await command("/erride");
      await page.waitForTimeout(1000);
      await command("/erridewall");
      await command("/erridex");
      await page.waitForTimeout(2100);
      const blocked = await sample("rider-carry-obeys-wall");
      assert.ok(
        blocked.radar.origin.x < 2568.3 && blocked.radar.origin.x > 2567.1,
      );
      await command("/ercolclear");
      await command("/erint0");
      await click("Disconnect");
      await wait(() => window.__opensaMp.session().connection === "closed");
      await wait(
        () =>
          window.__opensaPlayerAttachments.snapshot().length === 0 &&
          window.__opensaObjects.snapshot().length === 0,
      );
      const end = await sample("disconnect-clears-attachments");
      assert.equal(end.bones.length, 0);
      assert.equal(end.objects.length, 0);
      assert.equal(result.errors.length, 0);
      result.completed = true;
      save();
      out({ completed: true });
    } catch (error) {
      await sample("failure-state").catch(() => {});
      result.failure = error.stack || String(error);
      save();
      out({ failure: result.failure });
      await shot("failure").catch(() => {});
      process.exitCode = 1;
    }
  } catch (error) {
    result.failure = error.stack || String(error);
    save();
    out({ failure: result.failure });
    process.exitCode = 1;
  } finally {
    if (browser)
      await browser.close().catch((error) => {
        result.cleanupError = String(error);
        process.exitCode = 1;
      });
    if (peer && !peerClosed && peer.pid) {
      peer.kill("SIGTERM");
      await waitPeerClose(peer, () => peerClosed, 2000);
      if (!peerClosed) {
        peer.kill("SIGKILL");
        await waitPeerClose(peer, () => peerClosed, 1000);
      }
    }
    if (peer) {
      peer.stdout?.removeAllListeners("data");
      peer.stderr?.removeAllListeners("data");
      peer.stdout?.destroy();
      peer.stderr?.destroy();
    }
    if (peerLog) {
      peerLog.end();
      await new Promise((resolve) => {
        if (peerLog.writableFinished || peerLog.destroyed) return resolve();
        peerLog.once("finish", resolve);
        peerLog.once("error", resolve);
      });
    }
    save();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

function waitPeerClose(peer, isClosed, timeoutMs) {
  return new Promise((resolve) => {
    if (isClosed()) return resolve();
    const done = () => {
      clearTimeout(timer);
      peer.removeListener("close", done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    peer.once("close", done);
  });
}
