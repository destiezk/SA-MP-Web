import type { VehicleParams } from '@samp-web/netcode/index.js';

// @vitest-environment jsdom
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ActualDamageStatus from './vehicle-damage-status';

import { vehicleManualEntryAllowed, vehiclePropulsionEnabled } from '../../vehicle/vehicle-parameter-policy';
import { RemoteVehicleEntity } from './remote-vehicle';
import {
  remoteLightDamageApplies,
  type RemoteVehicleLampOptions,
  RemoteVehicleLampSystem,
} from './remote-vehicle-lights';

/** Counts every decode (real implementation) so the per-frame caching can be asserted. */
const decodes = vi.hoisted(() => ({ count: 0 }));
vi.mock('./vehicle-damage-status', async (importOriginal) => {
  const actual = await importOriginal<typeof ActualDamageStatus>();

  return {
    ...actual,
    decodeVehicleDamageStatus: (...args: Parameters<typeof actual.decodeVehicleDamageStatus>) => {
      decodes.count++;

      return actual.decodeVehicleDamageStatus(...args);
    },
  };
});

const params = (lights: number): VehicleParams => ({
  alarm: -1,
  bonnet: -1,
  boot: -1,
  doorBackLeft: -1,
  doorBackRight: -1,
  doorDriver: -1,
  doorPassenger: -1,
  doors: 1,
  engine: 0,
  lights,
  objective: -1,
  siren: -1,
  windowBackLeft: -1,
  windowBackRight: -1,
  windowDriver: -1,
  windowPassenger: -1,
});
const cleanups: (() => void)[] = [];
function setup(attach = true, extra: Partial<RemoteVehicleLampOptions> = {}) {
  const camera = new PerspectiveCamera(),
    entity = new RemoteVehicleEntity(5),
    object = new Group(),
    root = new Group();
  const geometry = new BoxGeometry(0.2, 0.1, 0.1),
    material = new MeshStandardMaterial();
  material.userData.lightType = 'head';
  object.add(new Mesh(geometry, material));
  root.add(entity.wrapper);
  camera.position.set(0, 10, 3);
  let current = true,
    interior = 0;
  const system = new RemoteVehicleLampSystem(
    entity,
    { halfExtents: [1, 2, 0.7], object },
    {
      camera,
      config: () => ({ coronaIntensity: 0.8, coronaSize: 0.28, intensity: 1 }),
      glowLayer: 1,
      isCurrent: () => current,
      localInterior: () => interior,
      root,
      ...extra,
    },
  );
  const body = {
    despawn: () => object.removeFromParent(),
    hold: (): void => {
      /* No physics body is needed by the render-only lamp adapter. */
    },
    object,
    seatLocal: [-0.4, 0, 0] as [number, number, number],
  };
  if (attach) entity.attach(body);
  cleanups.push(() => {
    system.dispose();
    entity.dispose();
    geometry.dispose();
    material.dispose();
  });

  return {
    attach: () => entity.attach(body),
    camera,
    entity,
    interior: (id: number) => {
      interior = id;
    },
    material,
    object,
    retire: () => {
      current = false;
    },
    root,
    system,
  };
}
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    createRadialGradient: () => ({
      addColorStop: (): void => {
        /* Texture rasterization is outside this material-state test. */
      },
    }),
    fillRect: (): void => {
      /* Texture rasterization is outside this material-state test. */
    },
    fillStyle: '',
  } as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  cleanups.splice(0).forEach((close) => close());
  vi.restoreAllMocks();
});
describe('explicit remote RPC24 lamp adapter', () => {
  describe('negative cases', () => {
    it('keeps unset/absent remote fallback unlit instead of inventing parked occupancy', () => {
      const h = setup();
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0);
      h.entity.setParams(params(1));
      h.system.update();
      expect(h.material.emissive.getHex()).not.toBe(0);
      for (const lights of [0, -1]) {
        h.entity.setParams(params(lights));
        h.system.update();
        expect(h.material.emissive.getHex()).toBe(0);
      }
    });
    it.each(['driver', 'passenger'] as const)(
      'suppresses a hidden duplicate during a local %s claim while retaining latest params',
      (role) => {
        const h = setup();
        h.entity.setParams(params(1));
        h.system.update();
        expect(h.material.emissive.getHex()).not.toBe(0);
        h.entity.claim(role);
        h.system.update();
        expect(h.material.emissive.getHex()).toBe(0);
        h.entity.setParams(params(0));
        h.entity.release(1000);
        h.system.update();
        expect(h.material.emissive.getHex()).toBe(0);
        expect(h.entity.paramsOf()).toEqual(params(0));
      },
    );
    it('hides wrong-interior and retired same-ID targets without transferring overrides', () => {
      const h = setup();
      h.entity.setParams(params(1));
      h.system.update();
      h.interior(1);
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0);
      h.interior(0);
      h.system.update();
      expect(h.material.emissive.getHex()).not.toBe(0);
      h.retire();
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0);
      const replacement = setup();
      replacement.system.update();
      expect(replacement.material.emissive.getHex()).toBe(0);
      expect(replacement.entity.paramsOf()).toBeNull();
    });
    it('suppresses an explicitly hidden remote wrapper and restores its live params when shown', () => {
      const h = setup();
      h.entity.setParams(params(1));
      h.system.update();
      expect(h.material.emissive.getHex()).not.toBe(0);
      h.entity.wrapper.visible = false;
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0);
      expect(h.root.children.filter((child) => child.name === 'HeadlightCorona' && child.visible)).toHaveLength(0);
      h.entity.wrapper.visible = true;
      h.system.update();
      expect(h.material.emissive.getHex()).not.toBe(0);
    });
    it('does not render a model before it is attached or after it is detached/disposed', () => {
      const h = setup(false);
      h.entity.setParams(params(1));
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0);
      h.attach();
      h.system.update();
      expect(h.material.emissive.getHex()).not.toBe(0);
      h.entity.dispose();
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0);
    });
  });
  describe('positive cases', () => {
    it('consumes params received before model attach and live updates without changing engine/doors', () => {
      const h = setup(false),
        original = params(1);
      h.entity.setParams(original);
      h.attach();
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0xfff2d0);
      expect(h.entity.paramsOf()).toEqual(original);
      expect(vehiclePropulsionEnabled(h.entity.paramsOf())).toBe(false);
      expect(vehicleManualEntryAllowed(h.entity.paramsOf())).toBe(false);
      h.entity.setParams(params(0));
      h.system.update();
      expect(h.material.emissive.getHex()).toBe(0);
      h.entity.setParams(params(1));
      h.system.update();
      expect(h.material.emissive.getHex()).not.toBe(0);
      expect(h.entity.paramsOf()).toEqual(original);
    });
  });
});

const damageOf = (LightStatus: number, TyreStatus = 0) => ({
  DoorStatus: 0,
  LightStatus,
  PanelStatus: 0,
  TyreStatus,
  VehicleID: 5,
});

/** Corona order mirrors native `isRight`: [frontRight, frontLeft, rearRight, rearLeft]. */
function lit(
  lightStatus: null | number,
  side: 'front' | 'rear' = 'front',
  tyres = 0,
  extra: Partial<RemoteVehicleLampOptions> = {},
) {
  const h = setup(true, extra);
  h.entity.setParams(params(1));
  if (lightStatus !== null) h.entity.setDamageStatus(damageOf(lightStatus, tyres));
  h.camera.position.set(0, side === 'front' ? 10 : -10, 3);
  h.camera.updateMatrixWorld(true);
  const shown = (): number[] => {
    h.system.update();

    return h.root.children
      .filter((child) => child.name === 'HeadlightCorona')
      .flatMap((child, index) => (child.visible ? [index] : []));
  };

  return { ...h, shown };
}
describe('remote broken lamps from RPC 106', () => {
  describe('negative cases', () => {
    it('keeps every lamp for a pristine or never-received damage status', () => {
      expect(lit(null).shown()).toEqual([0, 1]);
      expect(lit(0).shown()).toEqual([0, 1]);
      expect(lit(0, 'rear').shown()).toEqual([2, 3]);
    });
    it('ignores undefined bits, high bits of a field and tyre damage', () => {
      expect(lit(0xaa).shown()).toEqual([0, 1]);
      expect(lit(0xaa, 'rear').shown()).toEqual([2, 3]);
      expect(lit(0x100).shown()).toEqual([0, 1]);
      expect(lit(0, 'front', 0x0f).shown()).toEqual([0, 1]);
    });
    it('breaks only the front lamp named by its wire bit (FL 0, FR 2)', () => {
      expect(lit(1 << 0).shown()).toEqual([0]);
      expect(lit(1 << 2).shown()).toEqual([1]);
      expect(lit((1 << 0) | (1 << 2)).shown()).toEqual([]);
    });
    it('does not light a broken-lamp car whose params leave lights off', () => {
      const h = lit(1 << 0);
      h.entity.setParams(params(0));
      expect(h.shown()).toEqual([]);
      expect(h.material.emissive.getHex()).toBe(0);
    });
    it('[JUDGEMENT] reproduces native: the rear-right lamp is gated by the rear-left status (VA 0x6E1D83)', () => {
      expect(lit(1 << 4, 'rear').shown()).toEqual([2, 3]);
      expect(lit(1 << 6, 'rear').shown()).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('restores the lamps when a later RPC 106 reports them repaired', () => {
      const h = lit(1 << 0);
      expect(h.shown()).toEqual([0]);
      h.entity.setDamageStatus(damageOf(0));
      expect(h.shown()).toEqual([0, 1]);
    });
    it('keeps the lamp glass lit while the broken lamp corona is hidden', () => {
      const h = lit((1 << 0) | (1 << 2));
      expect(h.shown()).toEqual([]);
      expect(h.material.emissive.getHex()).toBe(0xfff2d0);
    });
  });
});

describe('remote broken lamps: per-frame cost', () => {
  describe('negative cases', () => {
    it('never decodes a vehicle without a stored status, however many frames run', () => {
      const h = lit(null);
      decodes.count = 0;
      for (let frame = 0; frame < 20; frame++) h.shown();
      expect(decodes.count).toBe(0);
    });
    it('does not decode while lightDamageApplies is false', () => {
      const h = lit(1 << 0, 'front', 0, { lightDamageApplies: () => false });
      decodes.count = 0;
      for (let frame = 0; frame < 20; frame++) h.shown();
      expect(decodes.count).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('decodes an unchanged light byte once, not once per frame', () => {
      const h = lit(1 << 0);
      decodes.count = 0;
      for (let frame = 0; frame < 50; frame++) expect(h.shown()).toEqual([0]);
      expect(decodes.count).toBe(1);
    });
    it('keeps the cache when only non-light bytes change, and re-decodes when the light byte changes', () => {
      const h = lit(1 << 0);
      h.shown();
      h.entity.setDamageStatus({ ...damageOf(1 << 0), PanelStatus: 0x11, TyreStatus: 4 });
      decodes.count = 0;
      expect(h.shown()).toEqual([0]);
      expect(decodes.count).toBe(0);
      h.entity.setDamageStatus(damageOf(1 << 2));
      decodes.count = 0;
      for (let frame = 0; frame < 10; frame++) expect(h.shown()).toEqual([1]);
      expect(decodes.count).toBe(1);
    });
    it('does not carry one vehicle cache into another system', () => {
      const first = lit(1 << 0);
      const second = lit(1 << 2);
      expect(first.shown()).toEqual([0]);
      expect(second.shown()).toEqual([1]);
    });
  });
});

describe('bike light damage exemption (native IGNORE_DAMAGE flag, 0x6BD65F)', () => {
  describe('negative cases', () => {
    it('keeps every bike lamp lit although RPC 106 reports both front lamps broken', () => {
      expect(lit(0x55, 'front', 0, { lightDamageApplies: () => false }).shown()).toEqual([0, 1]);
      expect(lit(0x55, 'rear', 0, { lightDamageApplies: () => false }).shown()).toEqual([2, 3]);
    });
    it('does not exempt an unset option or a car: the status still darkens the lamp', () => {
      expect(lit(1 << 0).shown()).toEqual([0]);
      expect(lit(1 << 0, 'front', 0, { lightDamageApplies: () => true }).shown()).toEqual([0]);
    });
    it('resolves bike and bmx types as exempt, and unknown or absent types as automobile', () => {
      expect(remoteLightDamageApplies('bike')).toBe(false);
      expect(remoteLightDamageApplies('Bike')).toBe(false);
      expect(remoteLightDamageApplies('bmx')).toBe(false);
      expect(remoteLightDamageApplies('car')).toBe(true);
      expect(remoteLightDamageApplies('quad')).toBe(true);
      expect(remoteLightDamageApplies('mystery')).toBe(true);
      expect(remoteLightDamageApplies(undefined)).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('follows a late answer: the exemption can flip while the vehicle exists', () => {
      let applies = false;
      const h = lit(1 << 0, 'front', 0, { lightDamageApplies: () => applies });
      expect(h.shown()).toEqual([0, 1]);
      applies = true;
      expect(h.shown()).toEqual([0]);
    });
  });
});
