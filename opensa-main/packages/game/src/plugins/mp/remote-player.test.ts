import type { RemoteAimSync } from '@samp-web/mp-sync/incoming-aim.js';
import type { RemoteFootSync } from '@samp-web/mp-sync/incoming-foot.js';

import { Bone, Group, Sprite, SpriteMaterial, Texture, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { SAMP_PED_BONES } from '../../adapters/gta-sa-ped-bones';
import { parachuteLink, parachuteWireIdOf } from '../../character/parachute';
import { RemotePedRig } from './remote-ped-rig';
import { aimYawFromFront, RemotePlayerEntity } from './remote-player';
import { RemoteVehicleEntity } from './remote-vehicle';

/** The GTA up axis — a standing ped keeps +Z vertical, a corpse tips it horizontal. */
const UP = new Vector3(0, 0, 1);
const NORTH = new Vector3(0, 1, 0);

/** A packet-203 relay body whose camera front is the given GTA Z-up direction. */
function aimFixture(frontX: number, frontY: number): RemoteAimSync {
  return {
    AimZ: 1,
    AspectRatio: 133,
    CamFrontVector: { x: frontX, y: frontY, z: 0 },
    CamMode: 53,
    CamPos: { x: 0, y: 0, z: 14 },
    PlayerID: 1,
    ZoomWepState: 64,
  };
}

function footSync(playerId: number, x: number, zAngle: number): RemoteFootSync {
  const half = zAngle / 2;

  return {
    AnimationFlags: 0,
    AnimationID: 0,
    HealthArmour: { x: 100, y: 0 },
    Keys: 0,
    LeftRight: 0,
    PlayerID: playerId,
    Position: { x, y: 0, z: 13 },
    Rotation: { w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) },
    SpecialAction: 0,
    SurfingData: { id: 0, offset: { x: 0, y: 0, z: 0 }, type: 0 },
    UpDown: 0,
    Velocity: { x: 0, y: 0, z: 0 },
    WeaponAdditionalKey: 0,
  };
}

/** Where the wrapper's rendered forward points on the ground plane (GTA yaw). */
function forwardOf(entity: RemotePlayerEntity): Vector3 {
  return NORTH.clone().applyQuaternion(entity.wrapper.quaternion);
}

/** How vertical the rendered pose still is (1 = standing, 0 = lying flat). */
function upnessOf(entity: RemotePlayerEntity): number {
  return UP.clone().applyQuaternion(entity.wrapper.quaternion).z;
}

describe('RemotePlayerEntity', () => {
  it('renders a wire-deployed canopy through stream-in, zero animation, weapon change and death', async () => {
    parachuteLink.host = { load: async (modelId) => {
      expect(modelId).toBe(3131);
      return new Group();
    } };
    const entity = new RemotePlayerEntity('parachutist', null);
    try {
      const foot = footSync(1, 0, 0);
      foot.WeaponAdditionalKey = 46 | 0x80; // extra key bits do not change weapon 46
      foot.AnimationID = parachuteWireIdOf('fall_skydive')!;
      entity.applyFoot(foot, 1000);
      entity.update(1000);
      expect(entity.wrapper.getObjectByName('ParachuteCanopy')).toBeUndefined();
      foot.AnimationID = parachuteWireIdOf('para_float')!; // stream-in mid-descent
      entity.applyFoot(foot, 1100);
      entity.update(1100);
      await Promise.resolve();
      await Promise.resolve();
      entity.update(1200);
      const canopy = entity.wrapper.getObjectByName('ParachuteCanopy')!;
      expect(canopy.visible).toBe(true);
      expect(canopy.scale.x).toBe(1);
      foot.AnimationID = 0;
      entity.applyFoot(foot, 1300);
      entity.update(1300);
      expect(canopy.visible).toBe(true);
      entity.setSeated(new RemoteVehicleEntity(7));
      expect(canopy.visible).toBe(false); // vehicle entry holsters parachute natively
      entity.setSeated(null);
      foot.AnimationID = parachuteWireIdOf('para_float')!;
      entity.applyFoot(foot, 1350);
      entity.update(1350);
      expect(canopy.visible).toBe(true);
      foot.WeaponAdditionalKey = 0;
      entity.applyFoot(foot, 1400);
      expect(canopy.visible).toBe(false);
      foot.WeaponAdditionalKey = 46;
      foot.AnimationID = parachuteWireIdOf('para_open')!;
      entity.applyFoot(foot, 1500);
      entity.update(1750);
      expect(canopy.visible).toBe(true);
      expect(canopy.scale.x).toBeCloseTo(0.5);
      entity.applyDeath(1800);
      expect(canopy.visible).toBe(false);
    } finally {
      entity.dispose();
      parachuteLink.host = null;
    }
  });
  describe('aimYawFromFront (GTA camera front → facing yaw)', () => {
    it('maps north (+Y) to yaw 0 and east (+X) to yaw −π/2', () => {
      expect(aimYawFromFront({ x: 0, y: 1 })).toBeCloseTo(0);
      expect(aimYawFromFront({ x: 1, y: 0 })).toBeCloseTo(-Math.PI / 2);
      expect(aimYawFromFront({ x: -1, y: 0 })).toBeCloseTo(Math.PI / 2);
    });

    it('uses only the horizontal components (CamFrontVector z is ignored)', () => {
      expect(aimYawFromFront({ x: 0.7071, y: 0 })).toBeCloseTo(-Math.PI / 2);
      expect(aimYawFromFront({ x: -0.5, y: 0.5 })).toBeCloseTo(Math.PI / 4);
    });
  });

  describe('negative cases', () => {
    it('keeps the foot-sync orientation while no aim ever arrives', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, Math.PI / 2), 1000);
      entity.update(1000);

      const forward = forwardOf(entity);
      expect(Math.atan2(-forward.x, forward.y)).toBeCloseTo(Math.PI / 2);
      expect(entity.wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(false);
    });

    it('blends the aim pose back out once aim updates go stale', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, Math.PI / 2), 1000);
      entity.update(1000);
      entity.applyAim(aimFixture(0, 1), 5000);
      entity.update(5000); // snapped to the aim facing (fresh)
      entity.update(5400); // still fresh (< 500 ms): holds the aim pose
      const aiming = forwardOf(entity);
      expect(Math.atan2(-aiming.x, aiming.y)).toBeCloseTo(0);

      entity.update(5600); // stale (600 ms since the last aim): blend-out done in one 180 ms step
      const reverted = forwardOf(entity);
      expect(Math.atan2(-reverted.x, reverted.y)).toBeCloseTo(Math.PI / 2);
      expect(entity.wrapper.quaternion.w).toBeCloseTo(Math.cos(Math.PI / 4));
      expect(entity.wrapper.quaternion.z).toBeCloseTo(Math.sin(Math.PI / 4));
      expect(entity.wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(false);
    });

    it('releases aim on FOLLOWPED camera packets while their weapon state can remain reloading', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, Math.PI / 2), 1000);
      entity.update(1000);
      entity.applyAim(aimFixture(0, 1), 1100);
      entity.update(1220);
      expect(entity.wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(true);
      entity.applyAim({ ...aimFixture(0, 1), CamMode: 4, ZoomWepState: 3 << 6 }, 1300);
      entity.update(1480);
      expect(entity.wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(false);
      expect(Math.atan2(-forwardOf(entity).x, forwardOf(entity).y)).toBeCloseTo(Math.PI / 2);
      entity.dispose();
    });

    it('does not apply the aim pose while seated (drive-by keeps the seat orientation)', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, Math.PI / 2), 1000);
      entity.setSeated(new RemoteVehicleEntity(7));
      entity.applyAim(aimFixture(1, 0), 1100);
      entity.update(1100);

      expect(entity.wrapper.quaternion.w).toBeCloseTo(1); // the vehicle's seat pose, untouched
      expect(entity.wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(false);
    });

    it('ignores aim sync once dead (the corpse stays down)', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, 0), 1000);
      entity.update(1000);
      entity.applyDeath(1100);
      entity.applyAim(aimFixture(1, 0), 1150);
      entity.update(1600);

      expect(upnessOf(entity)).toBeCloseTo(0); // lying flat, never turned east
      expect(entity.wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('turns the ped to face the aim direction (east → −π/2 about GTA +Z)', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, 0), 1000);
      entity.update(1000);
      entity.applyAim(aimFixture(1, 0), 5000);
      entity.update(5000);

      const forward = forwardOf(entity);
      expect(Math.atan2(-forward.x, forward.y)).toBeCloseTo(-Math.PI / 2);
      expect(entity.wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(true);
    });

    it('chooses backward and forward crouch from rendered positions with zero wire velocity and unchanged aim', () => {
      const entity = new RemotePlayerEntity('tester', null);
      const rig = new RemotePedRig({
        duration: (): number => 1,
        play: (): void => undefined,
        setSpeed: (): void => undefined,
        update: (): void => undefined,
      });
      entity.attach(new Group(), rig);
      const receive = (y: number, nowMs: number): void => {
        const packet = footSync(1, 0, 0);
        packet.Position.y = y;
        packet.SpecialAction = 1;
        expect(packet.Velocity).toEqual({ x: 0, y: 0, z: 0 });
        entity.applyFoot(packet, nowMs);
        entity.applyAim(aimFixture(0, 1), nowMs);
      };
      receive(0, 1000);
      entity.update(1000);
      receive(-0.2, 1100);
      entity.update(1150);
      expect(rig.decisionOf()).toMatchObject({ clip: 'guncrouchbwd', source: 'crouch' });
      entity.update(1200);
      entity.update(1210);
      expect(rig.decisionOf()?.clip).toBe('guncrouchbwd');
      receive(0, 1300);
      entity.update(1400);
      expect(rig.decisionOf()).toMatchObject({ clip: 'guncrouchfwd', source: 'crouch' });
      expect(Math.atan2(-forwardOf(entity).x, forwardOf(entity).y)).toBeCloseTo(0);
      entity.dispose();
    });

    it('keeps interpolating position while aiming (foot sync continues)', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, 0), 1000);
      entity.applyAim(aimFixture(1, 0), 1000);
      entity.update(1000);
      entity.applyFoot(footSync(1, 10, 0), 1100);
      entity.applyAim(aimFixture(1, 0), 1100);
      entity.update(1150); // halfway between the two foot snapshots

      expect(entity.wrapper.position.x).toBeCloseTo(5, 0);
      const forward = forwardOf(entity);
      expect(Math.atan2(-forward.x, forward.y)).toBeCloseTo(-Math.PI / 2); // orientation is the aim's
    });

    it('topples flat over half a second and holds the corpse', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 4, 0), 1000);
      entity.update(1000);
      entity.applyDeath(1100);
      entity.update(1100); // fall just started: still standing

      entity.update(1350); // halfway through: eased t² = 0.25 of the topple
      expect(upnessOf(entity)).toBeCloseTo(Math.cos((Math.PI / 2) * 0.25), 1);

      entity.update(1600); // fall complete
      expect(upnessOf(entity)).toBeCloseTo(0);
      expect(entity.wrapper.position.x).toBeCloseTo(4); // held where they stood
      expect(entity.wrapper.position.z).toBeCloseTo(13 - 0.7); // pelvis sunk to ground level

      entity.update(9000); // no further sync: the corpse keeps holding
      expect(upnessOf(entity)).toBeCloseTo(0);
      expect(entity.wrapper.position.x).toBeCloseTo(4);
    });

    it('falls where they stood even when death lands before the first render', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 4, 0), 1000);
      entity.applyDeath(1000); // same tick, never rendered yet
      entity.update(1500);

      expect(upnessOf(entity)).toBeCloseTo(0);
      expect(entity.wrapper.position.x).toBeCloseTo(4); // the buffered pose, not the origin
    });

    it('a respawn foot sync resets the fall and interpolation resumes', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, 0), 1000);
      entity.update(1000);
      entity.applyDeath(1100);
      entity.update(1600); // corpse is flat
      expect(upnessOf(entity)).toBeCloseTo(0);

      entity.applyFoot(footSync(1, 100, Math.PI / 2), 3000); // respawned elsewhere
      entity.update(3000); // newest snapshot just landed: renders the previous (death-spot) pose
      expect(upnessOf(entity)).toBeCloseTo(1); // standing again — no leftover fall rotation
      expect(entity.wrapper.position.z).toBeCloseTo(13); // death sink reverted

      entity.update(5000); // interpolation span (3000−1000) passed: at the respawn pose
      expect(entity.wrapper.position.x).toBeCloseTo(100);
      const forward = forwardOf(entity);
      expect(Math.atan2(-forward.x, forward.y)).toBeCloseTo(Math.PI / 2);
    });
  });
});

// ---------------------------------------------------------------------------
// M5-9 special actions: the foot-sync byte toggles the pose marker cube.
// ---------------------------------------------------------------------------

import { specialActionColor } from './remote-player';

describe('special actions', () => {
  describe('specialActionColor', () => {
    it('tints per action family', () => {
      expect(specialActionColor(6)).toBe(0xe35ec3); // dance
      expect(specialActionColor(10)).toBe(0xf2d02c); // hands up
      expect(specialActionColor(11)).toBe(0x39c5cf); // cellphone
      expect(specialActionColor(24)).toBe(0xd94b3d); // cuffed
      expect(specialActionColor(999)).toBe(0xcfcfcf); // unknown
    });
  });

  describe('RemotePlayerEntity.setSpecialAction', () => {
    it('shows the tinted cube on an action and hides it on 0', () => {
      const entity = new RemotePlayerEntity('tester', null);
      const marker = entity.wrapper.children.find((child) => child.type === 'Mesh') as
        | undefined
        | { material: { color: { getHex(): number } }; visible: boolean };
      expect(marker).toBeDefined();
      expect(marker!.visible).toBe(false);

      entity.setSpecialAction(10);
      expect(marker!.visible).toBe(true);
      expect(marker!.material.color.getHex()).toBe(specialActionColor(10));

      entity.setSpecialAction(0);
      expect(marker!.visible).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// M5-10: stream-in seed, replaceable ped/nametag, chat bubble, enter/exit tracking.
// ---------------------------------------------------------------------------

/** A canvas-less stand-in for the app's nametag/bubble sprites; `disposed` records texture disposal. */
function spriteFixture(name: string, disposed: string[]): Sprite {
  const texture = new Texture();
  texture.addEventListener('dispose', () => {
    disposed.push(name);
  });
  const sprite = new Sprite(new SpriteMaterial({ map: texture }));
  sprite.name = name;

  return sprite;
}

describe('stream-in seed, model swap, nametag and chat bubble (M5-10)', () => {
  describe('negative cases', () => {
    it('bubble setters without a bubble are no-ops; nothing is attached or announced at first', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.setBubble(null);
      entity.setBubbleVisible(false);

      expect(entity.hasBubble()).toBe(false);
      expect(entity.hasModel()).toBe(false);
      expect(entity.enteringVehicleOf()).toBeNull();
    });

    it('a nametag hidden before one exists stays hidden once it is attached', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.setNametagVisible(false);
      const tag = spriteFixture('tag', []);
      entity.setNametag('tester', tag);

      expect(tag.visible).toBe(false);
      entity.setNametagVisible(true);
      expect(tag.visible).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('seedPose renders the seeded pose at once and counts as a fresh snapshot', () => {
      const entity = new RemotePlayerEntity('tester', null);
      expect(entity.age(1000)).toBe(Number.POSITIVE_INFINITY);
      entity.seedPose({ x: 5, y: 6, z: 13 }, { w: Math.cos(Math.PI / 4), x: 0, y: 0, z: Math.sin(Math.PI / 4) }, 1000);
      expect(entity.age(1000)).toBe(0);
      entity.update(1000);

      expect(entity.wrapper.position.x).toBeCloseTo(5);
      expect(entity.wrapper.position.y).toBeCloseTo(6);
      const forward = forwardOf(entity);
      expect(Math.atan2(-forward.x, forward.y)).toBeCloseTo(Math.PI / 2);
    });

    it('seedPose replaces the interpolation history (a jump, not a slide) and revives a corpse', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(footSync(1, 0, 0), 1000);
      entity.update(1000);
      entity.applyDeath(1100);
      entity.update(1600);
      expect(upnessOf(entity)).toBeCloseTo(0);

      entity.seedPose({ x: 50, y: 0, z: 13 }, { w: 1, x: 0, y: 0, z: 0 }, 2000);
      entity.update(2000);
      expect(entity.wrapper.position.x).toBeCloseTo(50); // not interpolating from x = 0
      expect(upnessOf(entity)).toBeCloseTo(1);
    });

    it('releases exclusive model owners once on replacement and disposal', () => {
      const entity = new RemotePlayerEntity('tester', null);
      const releases: string[] = [];
      entity.attach(new Group(), null, () => {
        releases.push('first');
      });
      entity.attach(new Group(), null, () => {
        releases.push('second');
      });
      expect(releases).toEqual(['first']);
      entity.dispose();
      entity.dispose();
      expect(releases).toEqual(['first', 'second']);
    });

    it('attach replaces the previous ped model (skin change)', () => {
      const entity = new RemotePlayerEntity('tester', null);
      const first = new Group();
      const second = new Group();
      entity.attach(first);
      expect(entity.hasModel()).toBe(true);
      expect(first.parent).toBe(entity.wrapper);

      entity.attach(second);
      expect(first.parent).toBeNull();
      expect(second.parent).toBe(entity.wrapper);
    });

    it('setNametag replaces the sprite, disposes the old texture and renames the wrapper', () => {
      const disposed: string[] = [];
      const entity = new RemotePlayerEntity('old', spriteFixture('tag:old', disposed));
      expect(entity.wrapper.name).toBe('RemotePlayer:old');

      entity.setNametag('new', spriteFixture('tag:new', disposed));
      expect(entity.wrapper.name).toBe('RemotePlayer:new');
      expect(entity.wrapper.getObjectByName('tag:old')).toBeUndefined();
      expect(entity.wrapper.getObjectByName('tag:new')!.position.z).toBeCloseTo(1.6);
      expect(disposed).toEqual(['tag:old']);
    });

    it('setBubble hangs the sprite above the nametag, replaces it, and dispose frees it with the tag', () => {
      const disposed: string[] = [];
      const entity = new RemotePlayerEntity('tester', spriteFixture('tag', disposed));
      entity.setBubble(spriteFixture('bubble:a', disposed));
      const bubble = entity.wrapper.getObjectByName('bubble:a')!;
      expect(entity.hasBubble()).toBe(true);
      expect(bubble.position.z).toBeGreaterThan(1.6 + 0.45); // above the nametag and the action cube
      entity.setBubbleVisible(false);
      expect(bubble.visible).toBe(false);

      entity.setBubble(spriteFixture('bubble:b', disposed));
      expect(disposed).toEqual(['bubble:a']);
      expect(entity.wrapper.getObjectByName('bubble:a')).toBeUndefined();
      entity.setBubble(null);
      expect(entity.hasBubble()).toBe(false);
      expect(disposed).toEqual(['bubble:a', 'bubble:b']);

      entity.setBubble(spriteFixture('bubble:c', disposed));
      entity.dispose();
      expect(disposed).toEqual(['bubble:a', 'bubble:b', 'tag', 'bubble:c']);
    });

    it('an enter announcement is tracked until seated; an exit clears it', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.setEnteringVehicle(7);
      expect(entity.enteringVehicleOf()).toBe(7);

      entity.setSeated(new RemoteVehicleEntity(7));
      expect(entity.enteringVehicleOf()).toBeNull();
      entity.setEnteringVehicle(7);
      entity.setEnteringVehicle(null);
      expect(entity.enteringVehicleOf()).toBeNull();
    });
  });
});

describe('nametag vitals, anchor and world verdict (samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R3/R6)', () => {
  const vitalsTag = (log: [number, number][]) =>
    Object.assign(new Group(), { setVitals: (health: number, armour: number) => void log.push([health, armour]) });

  describe('negative cases', () => {
    it('a world verdict of hidden hides the tag even while RPC 80 allows it, and vice versa', () => {
      const entity = new RemotePlayerEntity('tester', null);
      const tag = new Group();
      entity.setNametag('tester', tag);
      entity.setTagWorldVisible(false);
      expect(tag.visible).toBe(false);
      entity.setTagWorldVisible(true);
      entity.setNametagVisible(false);
      expect(tag.visible).toBe(false);
    });

    it('a vitals-less tag (stub sprite) accepts relays without throwing', () => {
      const entity = new RemotePlayerEntity('tester', new Group());
      expect(() => entity.applyFoot(footSync(1, 0, 0), 1000)).not.toThrow();
    });

    it('does not take the right-thigh bone (SA-MP attach id 8) for the jaw: the anchor stays at the fixed height', () => {
      const root = new Group();
      root.rotation.x = -Math.PI / 2;
      const entity = new RemotePlayerEntity('tester', null);
      root.add(entity.wrapper);
      entity.wrapper.position.set(5, 6, 13);
      const model = new Group();
      const thigh = new Bone();
      thigh.userData.hanimId = SAMP_PED_BONES.get(8);
      thigh.position.set(0, 0, 0.05);
      model.add(thigh);
      entity.wrapper.add(model);
      entity.attach(model, null, () => undefined);
      root.updateWorldMatrix(true, true);

      expect(entity.tagAnchorWorld(new Vector3()).z).toBeCloseTo(14.6);
    });

    it('without a model or parent the anchor falls back to the origin + fixed height', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.wrapper.position.set(5, 6, 13);

      expect(entity.tagAnchorWorld(new Vector3()).toArray()).toEqual([5, 6, 14.6]);
    });
  });

  describe('positive cases', () => {
    it('pushes relayed foot health/armour to the tag and re-pushes onto a replacement tag', () => {
      const log: [number, number][] = [];
      const entity = new RemotePlayerEntity('tester', vitalsTag(log));
      const sync = footSync(1, 0, 0);
      sync.HealthArmour = { x: 40, y: 25 };
      entity.applyFoot(sync, 1000);
      expect(entity.vitalsOf()).toEqual({ armour: 25, health: 40 });
      expect(log[log.length - 1]).toEqual([40, 25]);
      const next: [number, number][] = [];
      entity.setNametag('renamed', vitalsTag(next));
      expect(next).toEqual([[40, 25]]);
    });

    it('anchors at the jaw bone in entity-root (Z-up) space even though the root is rotated to Y-up', () => {
      const root = new Group();
      root.rotation.x = -Math.PI / 2; // the engine's entity root
      const entity = new RemotePlayerEntity('tester', null);
      root.add(entity.wrapper);
      entity.wrapper.position.set(5, 6, 13);
      const model = new Group();
      const jaw = new Bone();
      jaw.userData.hanimId = SAMP_PED_BONES.get(18); // GTA bone tag 8 (jaw) is SA-MP attach id 18
      jaw.position.set(0, 0, 0.7);
      model.add(jaw);
      entity.wrapper.add(model);
      entity.attach(model, null, () => undefined);
      root.updateWorldMatrix(true, true);

      const anchor = entity.tagAnchorWorld(new Vector3());
      expect(anchor.x).toBeCloseTo(5);
      expect(anchor.y).toBeCloseTo(6);
      expect(anchor.z).toBeCloseTo(13.7);
    });

    it('updateTag places the sprite at the given entity-root anchor through the wrapper yaw and scales it by camera distance', () => {
      const entity = new RemotePlayerEntity('tester', null);
      const scales: number[] = [];
      const tag = Object.assign(new Group(), { applyCameraDistance: (d: number) => void scales.push(d) });
      entity.setNametag('tester', tag);
      entity.wrapper.position.set(10, 20, 13);
      entity.wrapper.rotation.z = Math.PI / 2; // facing −X: wrapper-local +X is world +Y
      entity.wrapper.updateMatrixWorld(true);
      entity.updateTag(new Vector3(10, 22, 15), 12);

      expect(scales).toEqual([12]);
      expect(tag.position.x).toBeCloseTo(2);
      expect(tag.position.y).toBeCloseTo(0);
      expect(tag.position.z).toBeCloseTo(2);
    });
  });
});
