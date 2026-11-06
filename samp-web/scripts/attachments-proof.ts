/** ER7/8/9 real-server wire oracle. Rendering, bones and rider physics require the browser proof.
 * Requires the bridge, Docker logs and derby attachment/rider commands. Run sequentially.
 * npm run proof:attachments -- [ws://bridge/path?target=host:port]
 * ENGINE_PROOF_CONTAINER overrides the Docker oracle (default omp-server).
 * --help exits before opening a connection. Scripts are outside normal tsconfig; check explicitly:
 * npx tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext
 *   --strict --esModuleInterop --skipLibCheck --types node scripts/attachments-proof.ts
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { RakNetWire } from "../src/client/raknet-wire.js";
import {
  SampSession,
  type VehicleEvent,
  type WorldEvent,
} from "../src/client/samp-session.js";
import { ObjectAttachmentType } from "../src/netcode/index.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";

type CreatedObject = Extract<WorldEvent, { type: "objectCreate" }>["data"];
type AttachmentSlot = Extract<WorldEvent, { type: "attachedObject" }>["data"];
type RawRpc = {
  id: number;
  hex: string;
  bytes: number;
  player?: number;
  slot?: number;
  create?: boolean;
};

const execFileAsync = promisify(execFile);
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
async function until(label: string, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`);
    await sleep(25);
  }
}
function near(actual: number, expected: number): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-4,
    `Expected ${actual} near ${expected}`,
  );
}
function vec(
  actual: { x: number; y: number; z: number },
  expected: readonly [number, number, number],
): void {
  near(actual.x, expected[0]);
  near(actual.y, expected[1]);
  near(actual.z, expected[2]);
}
function bridgeArgument(): { url: string; host: string; port: number } {
  if (process.argv.length > 3)
    throw new Error("Expected one optional bridge URL; use --help");
  const url = process.argv[2] ?? "ws://127.0.0.1:8765/?target=127.0.0.1:7777";
  const parsed = new URL(url);
  assert.ok(
    parsed.protocol === "ws:" || parsed.protocol === "wss:",
    "Bridge URL must use ws: or wss:",
  );
  const target = parsed.searchParams.get("target")?.match(/^([^:]+):(\d+)$/);
  assert.ok(target, "Bridge URL requires ?target=host:port");
  const port = Number(target[2]);
  assert.ok(
    Number.isInteger(port) && port >= 1 && port <= 65535,
    "Target port must be 1..65535",
  );
  return { url, host: target[1], port };
}

async function main(): Promise<void> {
  if (process.argv[2] === "--help" || process.argv[2] === "-h") {
    console.log(
      "Usage: npm run proof:attachments -- [ws://bridge/path?target=host:port]",
    );
    console.log("Default: ws://127.0.0.1:8765/?target=127.0.0.1:7777");
    console.log(
      "Requires compiled derby ER7/8/9 commands, bridge and Docker logs. Run sequentially with other proofs.",
    );
    console.log(
      "ENGINE_PROOF_CONTAINER overrides omp-server. This proves wire state only; run the browser gate for pixels, bone transforms and rider physics.",
    );
    return;
  }
  const bridge = bridgeArgument();
  const name = `erattach${Date.now().toString().slice(-6)}`;
  const since = new Date().toISOString();
  const transport = new WebSocketTransport(bridge.url);
  const raknet = new RakNetClient(transport);
  let session: SampSession | null = null;
  const evidence: Record<string, unknown> = {
    name,
    since,
    scope:
      "wire/server oracle only; rendering and physics are separate browser gates",
  };
  try {
    await transport.opened;
    const connection = await raknet.connect(bridge.host, bridge.port);
    const wire = new RakNetWire(raknet);
    const raw: RawRpc[] = [];
    const register = wire.onRpc.bind(wire);
    wire.onRpc = (callback) =>
      register((id, body) => {
        if ([44, 45, 46, 75, 99, 113].includes(id)) {
          const row: RawRpc = {
            id,
            hex: Buffer.from(body).toString("hex"),
            bytes: body.length,
          };
          if (id === 113 && body.length >= 7) {
            const view = new DataView(
              body.buffer,
              body.byteOffset,
              body.byteLength,
            );
            row.player = view.getUint16(0, true);
            row.slot = view.getUint32(2, true);
            row.create = (body[6] & 0x80) !== 0;
          }
          raw.push(row);
          console.log("[attachment-rpc]", JSON.stringify(row));
        }
        callback(id, body);
      });
    session = new SampSession(wire, { name, token: connection.token });
    const active = session;
    const events: WorldEvent[] = [];
    const vehicleEvents: VehicleEvent[] = [];
    const objects = new Map<number, CreatedObject>();
    const commands: string[] = [];
    active.onWorldEvent((event) => {
      events.push(event);
      if (event.type === "objectCreate")
        objects.set(event.data.ObjectID, event.data);
      if (event.type === "objectDestroy") objects.delete(event.data.ObjectID);
    });
    active.onVehicleEvent((event) => vehicleEvents.push(event));
    const command = (text: string): void => {
      commands.push(text);
      active.chat(text);
    };
    const find = (
      predicate: (o: CreatedObject) => boolean,
    ): CreatedObject | undefined => [...objects.values()].find(predicate);
    const move = async (
      text: string,
      id: number,
      target: readonly [number, number, number],
      speed: number,
      rotation: readonly [number, number, number],
    ): Promise<void> => {
      const start = events.length;
      command(text);
      await until(text, () =>
        events
          .slice(start)
          .some((e) => e.type === "objectMove" && e.data.ObjectID === id),
      );
      const event = events
        .slice(start)
        .find((e) => e.type === "objectMove" && e.data.ObjectID === id);
      assert.ok(event?.type === "objectMove");
      vec(event.data.TargetPos, target);
      near(event.data.Speed, speed);
      vec(event.data.TargetRot, rotation);
    };
    active.start();
    await until("spawn", () => active.state === "spawned");
    assert.ok(active.init);
    const selfId = active.init.PlayerID;
    evidence.playerId = selfId;

    const graphParent = (): CreatedObject | undefined =>
      find((o) => o.ModelID === 1365 && o.Position.x === 2540);
    const graphChild = (): CreatedObject | undefined =>
      find(
        (o) =>
          o.ModelID === 1502 &&
          o.AttachmentData.type === ObjectAttachmentType.Object &&
          o.AttachmentData.offset.y === 2,
      );
    const graphFixed = (): CreatedObject | undefined =>
      find(
        (o) =>
          o.ModelID === 1502 &&
          o.AttachmentData.type === ObjectAttachmentType.Object &&
          o.AttachmentData.offset.y === -2,
      );
    const graphNested = (): CreatedObject | undefined =>
      find(
        (o) =>
          o.ModelID === 18646 &&
          o.AttachmentData.type === ObjectAttachmentType.Object,
      );
    command("/erattach");
    await until(
      "all four object attachment graph records",
      () =>
        !!graphParent() && !!graphChild() && !!graphFixed() && !!graphNested(),
    );
    const parent = graphParent()!;
    const child = graphChild()!;
    const fixed = graphFixed()!;
    const nested = graphNested()!;
    assert.equal(
      child.AttachmentData.syncRotation,
      true,
      "Sync child must receive true on the actual RPC44 wire",
    );
    assert.equal(
      fixed.AttachmentData.syncRotation,
      false,
      "Fixed child must receive false on the actual RPC44 wire",
    );
    assert.equal(parent.AttachmentData.type, ObjectAttachmentType.None);
    assert.equal(child.AttachmentData.id, parent.ObjectID);
    vec(child.AttachmentData.offset, [0, 2, 1]);
    vec(child.AttachmentData.rotation, [0, 0, 30]);
    assert.equal(fixed.AttachmentData.id, parent.ObjectID);
    vec(fixed.AttachmentData.offset, [0, -2, 1]);
    vec(fixed.AttachmentData.rotation, [0, 0, 15]);
    assert.equal(nested.AttachmentData.id, child.ObjectID);
    assert.equal(nested.AttachmentData.syncRotation, true);
    vec(nested.AttachmentData.offset, [0.5, 0, 2]);
    evidence.graph = { parent, child, fixed, nested };
    await move(
      "/erattachmove",
      parent.ObjectID,
      [2544, -1675, 25],
      2,
      [0, 0, 90],
    );
    command("/erattachhide");
    await until("parent destruction", () => !objects.has(parent.ObjectID));
    assert.ok(
      objects.has(child.ObjectID) &&
        objects.has(fixed.ObjectID) &&
        objects.has(nested.ObjectID),
      "Children remain in client object pool while target is absent",
    );
    command("/erattachreturn");
    await until(
      "parent ID reentry",
      () => objects.get(parent.ObjectID)?.ModelID === 1365,
    );
    assert.equal(
      objects.get(parent.ObjectID)!.Rotation.z,
      45,
      "Reused parent carries degree rotation",
    );

    command("/ervehattach");
    await until(
      "vehicle attachment RPC44",
      () =>
        !!find(
          (o) =>
            o.ModelID === 18646 &&
            o.AttachmentData.type === ObjectAttachmentType.Vehicle,
        ),
    );
    const vehicleObject = find(
      (o) =>
        o.ModelID === 18646 &&
        o.AttachmentData.type === ObjectAttachmentType.Vehicle,
    )!;
    assert.equal(vehicleObject.AttachmentData.syncRotation, true);
    vec(vehicleObject.AttachmentData.offset, [0, 1, 1.5]);
    vec(vehicleObject.AttachmentData.rotation, [0, 0, 0]);
    const vehicleId = vehicleObject.AttachmentData.id;
    await until("attached vehicle streamed", () =>
      active.vehicles.has(vehicleId),
    );
    assert.equal(active.vehicles.get(vehicleId)!.ModelID, 500);
    command("/ervehmove");
    await until(
      "vehicle position/yaw",
      () =>
        vehicleEvents.some(
          (e) =>
            e.type === "position" &&
            e.data.VehicleID === vehicleId &&
            e.data.position.x === 2554,
        ) &&
        vehicleEvents.some(
          (e) =>
            e.type === "zAngle" &&
            e.data.VehicleID === vehicleId &&
            e.data.angle === 90,
        ),
    );
    evidence.vehicle = {
      object: vehicleObject,
      id: vehicleId,
      events: vehicleEvents,
    };

    command("/errootattach");
    await until("self root RPC75", () =>
      [...active.objectAttachmentsOf().values()].some(
        (a) => a.PlayerID === selfId,
      ),
    );
    const root = [...active.objectAttachmentsOf().values()].find(
      (a) => a.PlayerID === selfId,
    )!;
    assert.equal(objects.get(root.ObjectID)!.ModelID, 18637);
    vec(root.Offset, [1.5, 0, 0.6]);
    vec(root.Rotation, [0, 0, 0]);
    evidence.root = root;

    command("/erbones");
    const slot = (index: number): AttachmentSlot | undefined =>
      active.attachedObjectsOf().get(`${selfId}:${index}`);
    await until(
      "two self bone slots",
      () =>
        slot(8)?.AttachmentData.model === 18636 &&
        slot(9)?.AttachmentData.model === 18635,
    );
    const head = slot(8)!;
    const hand = slot(9)!;
    assert.equal(head.PlayerID, selfId);
    assert.equal(head.Create, true);
    assert.equal(head.Index, 8);
    assert.equal(head.AttachmentData.bone, 2);
    vec(head.AttachmentData.rotation, [0, 0, 0]);
    assert.deepEqual(head.AttachmentData.colour1, { r: 0, g: 0, b: 0, a: 0 });
    vec(head.AttachmentData.offset, [0.07, 0, 0]);
    vec(head.AttachmentData.scale, [1, 1, 1]);
    assert.equal(hand.Index, 9);
    assert.equal(hand.AttachmentData.bone, 6);
    vec(hand.AttachmentData.offset, [0, 0, 0]);
    vec(hand.AttachmentData.rotation, [0, 0, 0]);
    for (const index of [8, 9]) {
      assert.ok(
        raw.some(
          (row) =>
            row.id === 113 &&
            row.player === selfId &&
            row.slot === index &&
            row.create &&
            row.bytes === 59,
        ),
        "Native creation carries the full 465-bit attachment payload",
      );
    }
    vec(hand.AttachmentData.scale, [1.2, 1.2, 1.2]);
    assert.deepEqual(hand.AttachmentData.colour1, {
      r: 255,
      g: 0,
      b: 0,
      a: 255,
    });
    assert.deepEqual(hand.AttachmentData.colour2, { r: 0, g: 0, b: 0, a: 0 });
    command("/erbonereplace");
    await until(
      "same-slot model/bone replacement",
      () => slot(9)?.AttachmentData.model === 18633,
    );
    const replacement = slot(9)!;
    assert.equal(replacement.AttachmentData.bone, 5);
    vec(replacement.AttachmentData.offset, [0, 0, 0]);
    vec(replacement.AttachmentData.rotation, [0, 0, 0]);
    vec(replacement.AttachmentData.scale, [1.2, 1.2, 1.2]);
    assert.deepEqual(replacement.AttachmentData.colour1, {
      r: 0,
      g: 255,
      b: 0,
      a: 255,
    });
    assert.equal(slot(8), head, "Replacing slot9 must retain slot8");
    const removalStart = raw.length;
    const removalEventStart = events.length;
    command("/erboneoff");
    await until(
      "bone removals",
      () => slot(8) === undefined && slot(9) === undefined,
    );
    for (const index of [8, 9]) {
      const removal = raw
        .slice(removalStart)
        .find(
          (r) =>
            r.id === 113 &&
            r.player === selfId &&
            r.slot === index &&
            r.create === false,
        );
      assert.ok(removal);
      assert.equal(
        removal.bytes,
        7,
        "Native RemovePlayerAttachedObject ends after its 49-bit header",
      );
      assert.ok(
        events
          .slice(removalEventStart)
          .some(
            (e) =>
              e.type === "attachedObject" &&
              e.data.PlayerID === selfId &&
              e.data.Index === index &&
              !e.data.Create,
          ),
      );
    }
    evidence.bones = { head, hand, replacement };
    command("/erattachclear");
    await until(
      "all attachment graph objects cleared",
      () =>
        [
          parent.ObjectID,
          child.ObjectID,
          fixed.ObjectID,
          nested.ObjectID,
          vehicleObject.ObjectID,
          root.ObjectID,
        ].every((id) => !objects.has(id)) &&
        !active.objectAttachmentsOf().has(root.ObjectID),
    );

    command("/erride");
    await until(
      "rider platform RPC44",
      () => !!find((o) => o.ModelID === 19379 && o.Position.x === 2565),
    );
    const platform = find((o) => o.ModelID === 19379 && o.Position.x === 2565)!;
    vec(platform.Rotation, [0, 90, 0]);
    await move("/erridex", platform.ObjectID, [2569, -1675, 35], 2, [0, 90, 0]);
    await move(
      "/errideup",
      platform.ObjectID,
      [2569, -1675, 38],
      1.5,
      [0, 90, 0],
    );
    await move(
      "/erriderot",
      platform.ObjectID,
      [2569.1, -1675, 38],
      0.05,
      [0, 90, 90],
    );
    const teleStart = events.length;
    command("/erridetele");
    await until("platform teleport RPC45", () =>
      events
        .slice(teleStart)
        .some(
          (e) =>
            e.type === "objectSetPosition" &&
            e.data.ObjectID === platform.ObjectID &&
            e.data.Position.x === 2620,
        ),
    );
    evidence.platform = platform;
    command("/ercolclear");
    await until(
      "rider platform cleanup",
      () => !objects.has(platform.ObjectID),
    );

    const { stdout, stderr } = await execFileAsync(
      "docker",
      [
        "logs",
        "--since",
        since,
        process.env.ENGINE_PROOF_CONTAINER ?? "omp-server",
      ],
      { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
    );
    const oracle = stdout + stderr;
    assert.ok(oracle.includes(`[erattach] ${selfId} parent=`));
    assert.ok(
      oracle.includes(`[errootattach] ${selfId} target=${selfId} object=`),
    );
    for (const text of commands)
      assert.ok(
        oracle.includes(`[${text.slice(1)}] ${selfId}`),
        `Missing independent Docker oracle ${text}`,
      );
    evidence.commands = commands;
    evidence.raw = raw;
    evidence.oracle = oracle
      .split("\n")
      .filter((line) => line.includes("[er") || line.includes(name));
    console.log(JSON.stringify(evidence));
    console.log(
      "PROOF OK: object/vehicle/player root attachment wire state, bone slots/replacement/49-bit removal, movement degrees/speeds and cleanup; pixels/bone transforms/rider physics require browser acceptance",
    );
  } finally {
    session?.stop();
    raknet.close("attachment proof complete");
    await sleep(100);
    transport.close();
  }
}
main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
