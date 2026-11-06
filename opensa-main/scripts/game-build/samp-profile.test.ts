import { describe, expect, it } from 'vitest';

import {
  auditSampAssets,
  planSampAssets,
  planSampNativeObjectAssets,
  sampAssetSupplement,
  type SampProfileSource,
} from './samp-profile';

function binaryPlacements(): ArrayBuffer {
  const bytes = new Uint8Array(76 + 80);
  bytes.set(new TextEncoder().encode('bnry'));
  const view = new DataView(bytes.buffer);
  view.setUint32(4, 2, true);
  view.setUint32(28, 76, true);
  view.setUint32(76 + 28, 102, true);
  view.setInt32(76 + 32, 0x105, true);
  view.setUint32(116 + 28, 103, true);
  view.setInt32(116 + 32, 0, true);

  return bytes.buffer;
}

function fixture(missing: readonly string[] = [], cycle = false): SampProfileSource {
  const texts: Record<string, string> = {
    'data/interior.ide': `objs\n100, shell, child, 50, 0\n102, detail, shared, 50, 0\n103, exterior, ext, 50, 0\nend\nanim\n101, animated, child, intanim, 50, 0\nend\ntxdp\nchild, parent\n${cycle ? 'parent, child' : 'parent, grandparent'}\nend`,
    'data/maps/exterior.ipl': 'inst\n999, ignored, 0, 0, 0, 0, 0, 0, 0, 1, -1\nend',
    'data/maps/interior/shop.ipl':
      'inst\n100, shell, 5, 0, 0, 0, 0, 0, 0, 1, -1\n101, animated, 13, 0, 0, 0, 0, 0, 0, 1, -1\nend',
    'data/peds.ide': 'peds\n0, null, generic\n7, male01, male01\n290, special01, generic\nend',
    'data/vehicles.ide': 'cars\n430, predator, predator, boat, PREDATOR, PREDATR, null, ignore, 10, 0, 0\nend',
  };
  const files = new Map<string, ArrayBuffer>(
    [
      'male01.dff',
      'male01.txd',
      'anim/ped.ifp',
      'predator.dff',
      'predator.txd',
      'models/generic/vehicle.txd',
      'models/generic/wheels.txd',
      'shell.dff',
      'detail.dff',
      'animated.dff',
      'child.txd',
      'shared.txd',
      'parent.txd',
      'grandparent.txd',
      'intanim.ifp',
    ]
      .filter((name) => !missing.includes(name))
      .map((name) => [name, new ArrayBuffer(1)]),
  );
  files.set('int_stream0.ipl', binaryPlacements());

  return {
    get: (name) => files.get(name) ?? null,
    getText: (name) => texts[name] ?? null,
    names: [...Object.keys(texts), ...files.keys()],
  };
}

function nativeObjects(missing: readonly string[] = []): SampProfileSource {
  const texts: Record<string, string> = {
    'data/objects.ide':
      'objs\n3095, a51_jetdoor, child, 100, 0\n12, unavailable, missing, 100, 0\nend\nanim\n10, animated, child, objectanim, 100, 0\nend\ntobj\n11, timed, child, 100, 0, 18, 6\nend\ntxdp\nchild, parent\nend',
    'data/peds.ide': 'peds\n7, male01, male01\nend',
    'data/vehicles.ide': 'cars\n430, predator, predator, boat, PREDATOR, PREDATR, null, ignore, 10, 0, 0\nend',
    'data/world.ipl': 'inst\n10, animated, 0, 0, 0, 0, 0, 0, 0, 1, -1\n10, animated, 5, 0, 0, 0, 0, 0, 0, 1, -1\nend',
    'samp/samp.ide': 'objs\n3095, addon_shadow, addon, 100, 0\n19000, addon_only, addon, 100, 0\nend',
  };
  const files = new Map(
    ['a51_jetdoor.dff', 'child.txd', 'parent.txd', 'animated.dff', 'objectanim.ifp', 'timed.dff']
      .filter((name) => !missing.includes(name))
      .map((name) => [name, new ArrayBuffer(1)]),
  );

  return {
    get: (name) => files.get(name) ?? null,
    getText: (name) => texts[name] ?? null,
    names: [...Object.keys(texts), ...files.keys()],
  };
}

function sizes(source: SampProfileSource): (name: string) => null | number {
  return (name) => source.get(name)?.byteLength ?? null;
}

describe('native SA-MP asset profile', () => {
  describe('negative cases', () => {
    it('retains specialized aircraft, trailer, train and quad simulation gaps without gameplay claims', () => {
      const source = fixture();
      const getText = (name: string): null | string =>
        name === 'data/vehicles.ide'
          ? 'cars\n520, hydra, hydra, plane, HYDRA, HYDRA, null, ignore, 10, 0, 0\n569, freight, freight, train, FREIGHT, FREIGHT, null, ignore, 10, 0, 0\n435, trailer, trailer, trailer, TRAILER, TRAILER, null, ignore, 10, 0, 0\n471, quad, quad, quad, QUAD, QUAD, null, ignore, 10, 0, 0\nend'
          : source.getText(name);
      const plan = planSampAssets({ ...source, getText });
      expect(plan.records.filter((record) => record.category === 'vehicle').map((record) => record.physics)).toEqual(
        Array.from({ length: 4 }, () => 'specialized-physics-unimplemented'),
      );
      const audit = auditSampAssets(plan, sizes(source), new Map());
      expect(audit.records.every((record) => !record.gameplayVerified && !record.renderVerified)).toBe(true);
    });

    it('reports missing source and unpacked files without accepting a replacement skin', () => {
      const source = fixture(['male01.txd']);
      const audit = auditSampAssets(planSampAssets(source), sizes(source), new Map());
      expect(audit.records.find((record) => record.id === 7)?.state).toBe('source-missing');
      expect(audit.records.find((record) => record.id === 7)?.sourceMissing).toEqual(['male01.txd']);
      expect(audit.records.find((record) => record.id === 430)?.state).toBe('source-present-not-packed');
      expect(audit.categories.find((category) => category.category === 'ped')?.sourceComplete).toBe(0);
    });

    it('distinguishes unsupported CJ and dynamically rebound special slots from ordinary missing files', () => {
      const plan = planSampAssets(fixture());
      expect(plan.records.find((record) => record.id === 0)?.unsupported).toBe('cj-player-img-multipart');
      expect(plan.records.find((record) => record.id === 290)?.unsupported).toBe('dynamic-special-slot');
      expect(plan.files).not.toContain('null.dff');
      expect(plan.files).not.toContain('special01.dff');
    });

    it('terminates cyclic TXD parent dependencies and reports the cycle', () => {
      const plan = planSampAssets(fixture([], true));
      expect(plan.txdCycles).toEqual(['child']);
      expect(plan.records.find((record) => record.id === 100)?.files).toEqual(['child.txd', 'parent.txd', 'shell.dff']);
    });

    it('rejects mismatched packed file sizes as unverified availability', () => {
      const source = fixture();
      const plan = planSampAssets(source);
      const packed = new Map(
        plan.files.map((name) => [name, { bytes: name === 'predator.dff' ? 2 : 1, chunk: 'test.zip' }]),
      );
      const audit = auditSampAssets(plan, sizes(source), packed);
      expect(audit.records.find((record) => record.id === 430)?.state).toBe('packed-size-mismatch');
      expect(audit.categories.find((category) => category.category === 'vehicle')?.packedComplete).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('distinguishes bikes, bicycles and boats from generic cars without changing asset dependencies', () => {
      const source = fixture();
      const original = planSampAssets(source).records.find((record) => record.id === 430);
      const getText = (name: string): null | string =>
        name === 'data/vehicles.ide'
          ? 'cars\n430, predator, predator, boat, PREDATOR, PREDATR, null, ignore, 10, 0, 0\n461, pcj600, pcj600, bike, BIKE, PCJ600, null, bike, 10, 0, 0\n481, bmx, bmx, bmx, BMX, BMX, null, bmx, 10, 0, 0\n400, landstal, landstal, car, LANDSTAL, LANDSTK, null, normal, 10, 0, 0\nend'
          : source.getText(name);
      const plan = planSampAssets({ ...source, getText });
      expect(plan.records.find((record) => record.id === 430)?.files).toEqual(original?.files);
      expect(
        plan.records.filter((record) => record.category === 'vehicle').map((record) => [record.id, record.physics]),
      ).toEqual([
        [400, 'generic-ground-system'],
        [430, 'boat-buoyancy-system'],
        [461, 'two-wheel-balanced-system'],
        [481, 'two-wheel-balanced-system'],
      ]);
    });

    it('covers native short-row vehicles, recursive TXDs, animated interiors and low-byte binary areas', () => {
      const plan = planSampAssets(fixture());
      expect(plan.records.find((record) => record.id === 430)).toMatchObject({
        model: 'predator',
        physics: 'boat-buoyancy-system',
        vehicleType: 'boat',
      });
      expect(plan.records.find((record) => record.id === 101)?.files).toEqual([
        'animated.dff',
        'child.txd',
        'grandparent.txd',
        'intanim.ifp',
        'parent.txd',
      ]);
      expect(plan.records.find((record) => record.id === 102)?.areas).toEqual([5]);
      expect(plan.records.filter((record) => record.category === 'interior').map((record) => record.id)).toEqual([
        100, 101, 102,
      ]);
      expect(plan.files).not.toContain('exterior.dff');
    });

    it('preserves existing bucket membership, appending only missing dependencies deterministically', () => {
      const source = fixture();
      const plan = planSampAssets(source);
      const existing = new Set([
        'anim/ped.ifp',
        'male01.dff',
        'male01.txd',
        'models/generic/vehicle.txd',
        'models/generic/wheels.txd',
      ]);
      const supplement = sampAssetSupplement(plan, existing, new Set(source.names));
      expect(supplement.missing).toEqual([]);
      expect(supplement.models).not.toContain('male01.dff');
      expect(supplement.models).toEqual(['animated.dff', 'detail.dff', 'predator.dff', 'shell.dff']);
      expect(existing.size).toBe(5);
      expect(planSampAssets({ ...source, names: [...source.names].reverse() })).toEqual(plan);
    });

    it('reports packed presence separately from decoding or gameplay readiness', () => {
      const source = fixture();
      const plan = planSampAssets(source);
      const packed = new Map(plan.files.map((name) => [name, { bytes: 1, chunk: 'test.zip' }]));
      const audit = auditSampAssets(plan, sizes(source), packed);
      expect(audit.categories.find((category) => category.category === 'ped')).toMatchObject({
        eligible: 1,
        packedComplete: 1,
        unsupported: 2,
      });
      expect(audit.records.find((record) => record.id === 7)).toMatchObject({
        gameplayVerified: false,
        renderVerified: false,
        state: 'packed',
      });
      expect(audit.additionalFiles).toBe(0);
    });
  });
});

describe('additive native SA-MP object profile', () => {
  describe('negative cases', () => {
    it('retains incomplete catalog declarations without selecting orphaned dependencies for the build', () => {
      const source = nativeObjects(['parent.txd']);
      const plan = planSampNativeObjectAssets(source);
      const audit = auditSampAssets(plan, sizes(source), new Map());
      expect(plan.files).toEqual([]);
      expect(audit.records.find((record) => record.id === 3095)).toMatchObject({
        sourceMissing: ['parent.txd'],
        unsupported: 'missing-source-assets',
      });
      expect(audit.records.find((record) => record.id === 12)?.sourceMissing).toEqual([
        'missing.txd',
        'unavailable.dff',
      ]);
      expect(audit.categories.find((category) => category.category === 'native-object')).toMatchObject({
        declared: 4,
        eligible: 0,
        unsupported: 4,
      });
      expect(audit.missingSourceFiles).toEqual([]);
      expect(audit.sourceBytes).toBe(0);
      expect(audit.sourceFiles).toBe(0);
    });

    it('never counts ped, vehicle or addon declarations as native objects or permits addon shadowing', () => {
      const plan = planSampNativeObjectAssets(nativeObjects());
      expect(plan.records.map((record) => record.id)).toEqual([10, 11, 12, 3095]);
      expect(plan.records.find((record) => record.id === 3095)?.model).toBe('a51_jetdoor');
      expect(plan.files).not.toContain('addon_shadow.dff');
      expect(plan.files).not.toContain('male01.dff');
      expect(plan.files).not.toContain('predator.dff');
    });

    it('reports cyclic native object TXD inheritance instead of silently claiming complete dependencies', () => {
      const source = fixture([], true);
      expect(planSampNativeObjectAssets(source).txdCycles).toEqual(['child']);
    });
  });

  describe('positive cases', () => {
    it('covers unplaced model 3095, timed objects and animated objects with parent texture closure', () => {
      const plan = planSampNativeObjectAssets(nativeObjects());
      expect(plan.profile).toBe('samp-native-objects-v1');
      expect(plan.records.find((record) => record.id === 3095)).toMatchObject({
        files: ['a51_jetdoor.dff', 'child.txd', 'parent.txd'],
        ideName: 'data/objects.ide',
        placementCount: 0,
      });
      expect(plan.records.find((record) => record.id === 10)).toMatchObject({
        files: ['animated.dff', 'child.txd', 'objectanim.ifp', 'parent.txd'],
        placementCount: 2,
      });
      expect(plan.records.find((record) => record.id === 11)?.files).toEqual(['child.txd', 'parent.txd', 'timed.dff']);
      expect(plan.files).toHaveLength(6);
    });

    it('appends only new object dependencies after accepted native and addon assets', () => {
      const source = nativeObjects();
      const plan = planSampNativeObjectAssets(source);
      const accepted = new Set(['child.txd', 'objectanim.ifp', 'parent.txd']);
      const before = [...accepted];
      const supplement = sampAssetSupplement(plan, accepted, new Set(source.names));
      expect(supplement).toEqual({
        missing: [],
        models: ['a51_jetdoor.dff', 'animated.dff', 'timed.dff'],
        others: [],
        textures: [],
      });
      expect([...accepted]).toEqual(before);
      expect(planSampNativeObjectAssets({ ...source, names: [...source.names].reverse() })).toEqual(plan);
      expect(planSampAssets(source).files).not.toContain('a51_jetdoor.dff');
    });
  });
});
