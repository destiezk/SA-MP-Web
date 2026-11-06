import type { SetVehicleDamageStatus } from '@samp-web/netcode/index.js';

import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import {
  applyVehicleDamageStatusVisual,
  decodeVehicleDamageStatus,
  DEFLATED_WHEEL_SCALE,
  localDamageActionsOf,
  overlayLocalDamageTransitions,
  wheelRigTyrePositionOf,
} from './vehicle-damage-status';

/** A `buildVehicle` damageable part: the `_ok` mesh visible, its `_dam` partner hidden. */
function damagePair(root: Group, name: string): { dam: Group; ok: Group } {
  const ok = new Group();
  ok.name = `${name}_ok`;
  const dam = new Group();
  dam.name = `${name}_dam`;
  dam.visible = false;
  root.add(ok, dam);

  return { dam, ok };
}

/** One `buildVehicle` wheel rig: pivot Group (named per the shared/per-corner convention) → spinner → mesh. */
/** One panel field: an `eDamageState` value (2 damaged / 4 removed) in the nibble at `shift`. */
function panelField(state: number, shift: number): number {
  return state << shift;
}

/** A hand-built RPC 106 payload (the wire reads VehicleID u16, Panel u32, Door u32, Light u8, Tyre u8). */
function statusOf(
  overrides: Partial<{ DoorStatus: number; LightStatus: number; PanelStatus: number; TyreStatus: number }> = {},
): SetVehicleDamageStatus {
  return { DoorStatus: 0, LightStatus: 0, PanelStatus: 0, TyreStatus: 0, VehicleID: 1, ...overrides };
}

function wheelRig(root: Group, name: string): Group {
  const pivot = new Group();
  pivot.name = name;
  const spinner = new Group();
  spinner.name = `${name}_spin`;
  spinner.scale.set(1, 1, 1);
  const mesh = new Group();
  mesh.name = `${name}_mesh`;
  spinner.add(mesh);
  pivot.add(spinner);
  root.add(pivot);

  return spinner;
}

describe('decodeVehicleDamageStatus', () => {
  describe('negative cases', () => {
    it('decodes a pristine status to nothing burst, broken, opened or damaged', () => {
      expect(decodeVehicleDamageStatus(statusOf())).toEqual({
        burstTyres: { frontLeft: false, frontRight: false, rearLeft: false, rearRight: false },
        doors: { bonnet: 'ok', boot: 'ok', frontLeft: 'ok', frontRight: 'ok' },
        lightsBroken: { frontLeft: false, frontRight: false, rearLeft: false, rearRight: false },
        panels: {
          frontBumper: 'ok',
          frontLeft: 'ok',
          frontRight: 'ok',
          rearBumper: 'ok',
          rearLeft: 'ok',
          rearRight: 'ok',
          windscreen: 'ok',
        },
      });
    });

    it('masks a tyre/light byte above 255 to its low 8 bits (wire is u8)', () => {
      // 0x104 = junk bit 8 + real bit 2: only the rear-left tyre burst survives the mask.
      expect(decodeVehicleDamageStatus(statusOf({ TyreStatus: 0x104 })).burstTyres).toEqual({
        frontLeft: false,
        frontRight: false,
        rearLeft: true,
        rearRight: false,
      });
      expect(decodeVehicleDamageStatus(statusOf({ LightStatus: 0x101 })).lightsBroken).toEqual({
        frontLeft: true,
        frontRight: false,
        rearLeft: false,
        rearRight: false,
      });
    });

    it('reads u32 fields above 2^31 as unsigned (bit 31 lands in the last field, not a sign flip)', () => {
      // 0x80000004: bonnet field 0b100 = removed; the bit-31 junk sits in the last nibble/field.
      const decoded = decodeVehicleDamageStatus(statusOf({ DoorStatus: 0x80000004, PanelStatus: 0x80000004 }));
      expect(decoded.doors.bonnet).toBe('missing');
      expect(decoded.doors.frontRight).toBe('ok'); // last door field 0b1000 & 0b111: junk masked
      expect(decoded.panels.frontLeft).toBe('missing');
      expect(decoded.panels.rearBumper).toBe('ok'); // last panel nibble 0b1000 & 0b1111: no removed bit
    });

    it('decodes junk panel-nibble values by their bits with the removed bit dominant', () => {
      // 0xF in the front-left nibble: removed bit set → 'missing' regardless of the opened/damaged bits.
      expect(decodeVehicleDamageStatus(statusOf({ PanelStatus: 0xf })).panels.frontLeft).toBe('missing');
    });
  });

  describe('positive cases', () => {
    it('decodes the wiki "1010" tyre example as both FRONT tyres burst (bits 3 and 1)', () => {
      expect(decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b1010 })).burstTyres).toEqual({
        frontLeft: true,
        frontRight: true,
        rearLeft: false,
        rearRight: false,
      });
    });

    it('decodes each tyre bit to its corner: bit 0 rear-right, 1 front-right, 2 rear-left, 3 front-left', () => {
      expect(decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b0001 })).burstTyres.rearRight).toBe(true);
      expect(decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b0010 })).burstTyres.frontRight).toBe(true);
      expect(decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b0100 })).burstTyres.rearLeft).toBe(true);
      expect(decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b1000 })).burstTyres.frontLeft).toBe(true);
    });

    it('decodes door fields byte-aligned (bonnet 0, boot 8, front-left 16, front-right 24) with 3-bit states', () => {
      const doors = (1 << 0) | (2 << 8) | (3 << 16) | (4 << 24);
      expect(decodeVehicleDamageStatus(statusOf({ DoorStatus: doors })).doors).toEqual({
        bonnet: 'opened',
        boot: 'damaged',
        frontLeft: 'openedDamaged',
        frontRight: 'missing',
      });
    });

    it('decodes the seven panel nibbles in ePanels order (wings, windscreen, bumpers)', () => {
      const panels = panelField(2, 0) | panelField(4, 4) | panelField(2, 16) | panelField(4, 20) | panelField(4, 24);
      const decoded = decodeVehicleDamageStatus(statusOf({ PanelStatus: panels }));
      expect(decoded.panels.frontLeft).toBe('damaged');
      expect(decoded.panels.frontRight).toBe('missing');
      expect(decoded.panels.rearLeft).toBe('ok');
      expect(decoded.panels.rearRight).toBe('ok');
      expect(decoded.panels.windscreen).toBe('damaged');
      expect(decoded.panels.frontBumper).toBe('missing');
      expect(decoded.panels.rearBumper).toBe('missing');
    });

    it('decodes the wiki light combos: 1 = front-left, 4 = front-right, 64 = rear (left) lights', () => {
      expect(decodeVehicleDamageStatus(statusOf({ LightStatus: 1 })).lightsBroken).toEqual({
        frontLeft: true,
        frontRight: false,
        rearLeft: false,
        rearRight: false,
      });
      expect(decodeVehicleDamageStatus(statusOf({ LightStatus: 4 })).lightsBroken.frontRight).toBe(true);
      // 69 = 64+4+1 (a wiki-listed value): both listed lamps and the rears together.
      const decoded = decodeVehicleDamageStatus(statusOf({ LightStatus: 69 }));
      expect(decoded.lightsBroken.frontLeft).toBe(true);
      expect(decoded.lightsBroken.frontRight).toBe(true);
      expect(decoded.lightsBroken.rearLeft).toBe(true);
      expect(decoded.lightsBroken.rearRight).toBe(false); // vanilla rear-right bit 4 is unset in 69
    });
  });
});

describe('wheelRigTyrePositionOf', () => {
  describe('negative cases', () => {
    it('rejects non-rig names: body meshes, spinners and unrelated frames', () => {
      expect(wheelRigTyrePositionOf('wheel_lf_dummy_mesh')).toBe(null);
      expect(wheelRigTyrePositionOf('wheel_lf_dummy_spin')).toBe(null);
      expect(wheelRigTyrePositionOf('chassis')).toBe(null);
      expect(wheelRigTyrePositionOf('')).toBe(null);
    });

    it('rejects middle-axle wheels (lm/rm): the 4-bit wire has no slot for them', () => {
      expect(wheelRigTyrePositionOf('wheel_lm_dummy')).toBe(null);
      expect(wheelRigTyrePositionOf('wheel_rm')).toBe(null);
    });
  });

  describe('positive cases', () => {
    it('maps the shared-wheel dummy names to their corners', () => {
      expect(wheelRigTyrePositionOf('wheel_lf_dummy')).toBe('frontLeft');
      expect(wheelRigTyrePositionOf('wheel_rf_dummy')).toBe('frontRight');
      expect(wheelRigTyrePositionOf('wheel_lb_dummy')).toBe('rearLeft');
      expect(wheelRigTyrePositionOf('wheel_rb_dummy')).toBe('rearRight');
    });

    it('maps the per-corner atomic names (no _dummy suffix) to the same corners', () => {
      expect(wheelRigTyrePositionOf('wheel_lf')).toBe('frontLeft');
      expect(wheelRigTyrePositionOf('wheel_rb')).toBe('rearRight');
    });

    it('maps bike frames into the front-left / rear-left slots', () => {
      expect(wheelRigTyrePositionOf('wheel_front')).toBe('frontLeft');
      expect(wheelRigTyrePositionOf('wheel_rear')).toBe('rearLeft');
    });
  });
});

describe('applyVehicleDamageStatusVisual', () => {
  describe('negative cases', () => {
    it('leaves a model without wheel rigs untouched', () => {
      const root = new Group();
      const chassis = new Group();
      chassis.name = 'chassis';
      root.add(chassis);
      expect(() =>
        applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b1111 }))),
      ).not.toThrow();
    });

    it('skips a rig whose pivot has no spinner child (never fabricates a scale)', () => {
      const root = new Group();
      const pivot = new Group();
      pivot.name = 'wheel_lf_dummy';
      root.add(pivot);
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b1000 })));
      expect(pivot.scale.z).toBe(1);
    });

    it('does not touch a non-burst wheel (only the matching corner squashes)', () => {
      const root = new Group();
      const frontLeft = wheelRig(root, 'wheel_lf_dummy');
      const rearRight = wheelRig(root, 'wheel_rb_dummy');
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b0001 })));
      expect(frontLeft.scale.z).toBe(1);
      expect(rearRight.scale.z).toBe(DEFLATED_WHEEL_SCALE);
    });
  });

  describe('positive cases', () => {
    it('squashes exactly the burst corners along the vehicle up axis (spinner local z)', () => {
      const root = new Group();
      const spinners = {
        frontLeft: wheelRig(root, 'wheel_lf_dummy'),
        frontRight: wheelRig(root, 'wheel_rf_dummy'),
        rearLeft: wheelRig(root, 'wheel_lb_dummy'),
        rearRight: wheelRig(root, 'wheel_rb_dummy'),
      };
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b1010 })));
      expect(spinners.frontLeft.scale.z).toBe(DEFLATED_WHEEL_SCALE);
      expect(spinners.frontRight.scale.z).toBe(DEFLATED_WHEEL_SCALE);
      expect(spinners.rearLeft.scale.z).toBe(1);
      expect(spinners.rearRight.scale.z).toBe(1);
    });

    it('restores a previously burst wheel when a later status clears the bit (idempotent apply)', () => {
      const root = new Group();
      const spinner = wheelRig(root, 'wheel_rf'); // per-corner convention rig
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b0010 })));
      expect(spinner.scale.z).toBe(DEFLATED_WHEEL_SCALE);
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ TyreStatus: 0b0000 })));
      expect(spinner.scale.z).toBe(1);
    });

    it('presents a damaged door as the _dam mesh over the hidden _ok (SetDoorDamage ATOMIC_DAMAGED)', () => {
      const root = new Group();
      const bonnet = damagePair(root, 'bonnet');
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ DoorStatus: 0b010 })));
      expect(bonnet.dam.visible).toBe(true);
      expect(bonnet.ok.visible).toBe(false);
    });

    it('hides both meshes of a missing door (DAMSTATE_NOTPRESENT → ATOMIC_NONE)', () => {
      const root = new Group();
      const bonnet = damagePair(root, 'bonnet');
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ DoorStatus: 0b100 })));
      expect(bonnet.dam.visible).toBe(false);
      expect(bonnet.ok.visible).toBe(false);
    });

    it('a later ok status restores the _ok mesh (idempotent apply)', () => {
      const root = new Group();
      const bonnet = damagePair(root, 'bonnet');
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ DoorStatus: 0b010 })));
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf()));
      expect(bonnet.ok.visible).toBe(true);
      expect(bonnet.dam.visible).toBe(false);
    });

    it('presents panels the same way: a damaged bumper shows bump_front_dam', () => {
      const root = new Group();
      const bumper = damagePair(root, 'bump_front');
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ PanelStatus: panelField(2, 20) })));
      expect(bumper.dam.visible).toBe(true);
      expect(bumper.ok.visible).toBe(false);
    });

    it('hides a detached panel at state 3 while a door at state 3 remains damaged', () => {
      const root = new Group();
      const bumper = damagePair(root, 'bump_front');
      const bonnet = damagePair(root, 'bonnet');
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ PanelStatus: panelField(3, 20), DoorStatus: 3 })));
      expect(bumper.ok.visible).toBe(false);
      expect(bumper.dam.visible).toBe(false);
      expect(bonnet.ok.visible).toBe(false);
      expect(bonnet.dam.visible).toBe(true);
    });

    it('an opened door (a swing the rigs do not model) leaves both meshes untouched', () => {
      const root = new Group();
      const bonnet = damagePair(root, 'bonnet');
      applyVehicleDamageStatusVisual(root, decodeVehicleDamageStatus(statusOf({ DoorStatus: 0b001 })));
      expect(bonnet.ok.visible).toBe(true);
      expect(bonnet.dam.visible).toBe(false);
    });
  });
});

describe('localDamageActionsOf', () => {
  /** Actions as `partName:kind` strings (fixed key order; avoids underscore-key literals). */
  const pairs = (actions: { kind: string; partName: string }[]): string[] =>
    actions.map((a) => `${a.partName}:${a.kind}`);

  describe('negative cases', () => {
    it('wing panel keys produce no action (SA cars carry no wing atomics)', () => {
      const wings = panelField(4, 0) | panelField(4, 4) | panelField(4, 8) | panelField(4, 12);
      const actions = localDamageActionsOf(decodeVehicleDamageStatus(statusOf({ PanelStatus: wings })));
      expect(pairs(actions)).toEqual([
        'bump_front:restore',
        'bump_rear:restore',
        'windscreen:restore',
        'bonnet:restore',
        'boot:restore',
        'door_lf:restore',
        'door_rf:restore',
      ]);
    });

    it('a bare opened door is a swing, not a pop-off — that door draws nothing', () => {
      const actions = localDamageActionsOf(decodeVehicleDamageStatus(statusOf({ DoorStatus: 0b001 })));
      expect(pairs(actions)).not.toContain('bonnet:detach');
      expect(pairs(actions)).not.toContain('bonnet:deform');
    });

    it('a panel opened state (not producible natively) stays undrawn', () => {
      const actions = localDamageActionsOf(decodeVehicleDamageStatus(statusOf({ PanelStatus: panelField(1, 16) })));
      expect(pairs(actions)).not.toContain('windscreen:deform');
      expect(pairs(actions)).not.toContain('windscreen:detach');
    });
  });

  describe('positive cases', () => {
    it('a zero status restores every modelled part in fixed key order (panels then doors)', () => {
      expect(pairs(localDamageActionsOf(decodeVehicleDamageStatus(statusOf())))).toEqual([
        'bump_front:restore',
        'bump_rear:restore',
        'windscreen:restore',
        'bonnet:restore',
        'boot:restore',
        'door_lf:restore',
        'door_rf:restore',
      ]);
    });

    it('the accepted /vdmg shape deforms the bonnet (doors 0x22) and skips the opened panels', () => {
      expect(pairs(localDamageActionsOf(decodeVehicleDamageStatus(statusOf({ DoorStatus: 0x22 }))))).toEqual([
        'bump_front:restore',
        'bump_rear:restore',
        'windscreen:restore',
        'bonnet:deform',
        'boot:restore',
        'door_lf:restore',
        'door_rf:restore',
      ]);
    });

    it('missing bits pop parts off; damaged bits deform (windscreen missing + bonnet missing)', () => {
      const status = statusOf({ DoorStatus: 0b100, PanelStatus: panelField(4, 16) });
      expect(pairs(localDamageActionsOf(decodeVehicleDamageStatus(status)))).toEqual([
        'bump_front:restore',
        'bump_rear:restore',
        'windscreen:detach',
        'bonnet:detach',
        'boot:restore',
        'door_lf:restore',
        'door_rf:restore',
      ]);
    });

    it('bumpers land on their bump_front/bump_rear atomics', () => {
      const status = statusOf({ PanelStatus: panelField(2, 20) | panelField(2, 24) });
      expect(pairs(localDamageActionsOf(decodeVehicleDamageStatus(status)))).toContain('bump_front:deform');
      expect(pairs(localDamageActionsOf(decodeVehicleDamageStatus(status)))).toContain('bump_rear:deform');
    });

    it('a panel openedDamaged is its native off state — it detaches, unlike a door', () => {
      const actions = localDamageActionsOf(
        decodeVehicleDamageStatus(statusOf({ DoorStatus: 0b011, PanelStatus: panelField(3, 20) })),
      );
      expect(pairs(actions)).toContain('bump_front:detach');
      expect(pairs(actions)).toContain('bonnet:deform'); // a door at openedDamaged stays on the car
      expect(pairs(actions)).not.toContain('bonnet:detach');
    });
  });
});


describe('pending collision overlay', () => {
  it('retains a newer local transition while preserving other incoming fields', () => {
    const decoded = decodeVehicleDamageStatus(statusOf({ DoorStatus: 0x00000200, PanelStatus: 0x00200000, TyreStatus: 2 }));
    const pending = new Map([['bump_rear', { state: 'damaged' as const }], ['boot', { state: 'openedDamaged' as const }]]);
    const merged = overlayLocalDamageTransitions(decoded, pending);
    expect(merged.panels.rearBumper).toBe('damaged');
    expect(merged.panels.frontBumper).toBe('damaged');
    expect(merged.doors.boot).toBe('openedDamaged');
    expect(merged.burstTyres.frontRight).toBe(true);
    expect(decoded.doors.boot).toBe('damaged');
  });
});
