import { AdditiveBlending, Object3D, Points, type PointsMaterial } from 'three';
import { describe, expect, it } from 'vitest';

import { AircraftDamageFx } from './aircraft-damage-fx';
import { AircraftVisual } from './aircraft-visual';

const fixedRandom = (): number => 0.5;

function aircraft(withEngine = true): { engine: Object3D; plane: Object3D; world: Object3D } {
  const world = new Object3D();
  const plane = new Object3D();
  const engine = new Object3D();
  engine.name = 'engine';
  engine.position.set(0, 3, 1);
  if (withEngine) plane.add(engine);
  world.add(plane);

  return { engine, plane, world };
}

function run(fx: AircraftDamageFx, seconds: number, health: number): void {
  for (let i = 0; i < seconds * 50; i += 1) fx.update(1 / 50, health);
}

const firePointsOf = (plane: Object3D): Points | undefined =>
  pointsOf(plane).find((p) => (p.material as PointsMaterial).blending === AdditiveBlending);

const pointsOf = (plane: Object3D): Points[] => plane.children.filter((c): c is Points => c instanceof Points);

describe('AircraftDamageFx', () => {
  describe('negative cases', () => {
    it('allocates and emits nothing for a pristine or unknown health', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 3, 1000);
      fx.update(0.02, Number.NaN);
      expect(fx.snapshot()).toEqual({ burnMs: 0, fire: 0, smoke: 0, stage: 'ok' });
      expect(pointsOf(plane)).toHaveLength(0);
    });

    it('does not smoke at exactly 250 and stops for a wreck (health 0)', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 1, 250);
      expect(fx.snapshot().smoke).toBe(0);
      run(fx, 1, 0);
      expect(fx.snapshot().stage).toBe('wrecked');
      expect(fx.snapshot().smoke).toBe(0);
    });

    it('emits no fire before 2.5 s of burn', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 2.4, 100);
      expect(fx.snapshot().stage).toBe('smoke');
      expect(fx.snapshot().fire).toBe(0);
    });

    it('survives a detached aircraft (no parent) and a huge frame time', () => {
      const plane = new Object3D();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      fx.update(60, 100);
      expect(fx.snapshot().stage).toBe('smoke');
      expect(fx.snapshot().burnMs).toBe(100);
    });
  });

  describe('positive cases', () => {
    it('smokes at 25 per second below 250 health and attaches one Points child', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 1, 100);
      expect(fx.snapshot().stage).toBe('smoke');
      expect(fx.snapshot().smoke).toBeGreaterThanOrEqual(24);
      expect(fx.snapshot().smoke).toBeLessThanOrEqual(26);
      expect(pointsOf(plane)).toHaveLength(1);
    });

    it('turns to fire past 2.5 s and emits fire particles at the engine frame', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 3, 100);
      const snapshot = fx.snapshot();
      expect(snapshot.stage).toBe('fire');
      expect(snapshot.fire).toBeGreaterThan(0);
      const fire = firePointsOf(plane);
      const position = fire?.geometry.attributes.position;
      expect(position?.getX(0)).toBeCloseTo(0, 5);
      expect(position?.getY(0)).toBeCloseTo(3, 1);
      expect(position?.getZ(0)).toBeGreaterThan(0.9);
    });

    it('falls back to the model origin for a model without an engine frame', () => {
      const { plane } = aircraft(false);
      plane.position.set(10, 20, 30);
      const fx = new AircraftDamageFx(plane, 'cropdust', fixedRandom);
      run(fx, 3, 100);
      const fire = firePointsOf(plane);
      expect(fire?.geometry.attributes.position.getX(0)).toBeCloseTo(10, 1);
      expect(fire?.geometry.attributes.position.getY(0)).toBeCloseTo(20, 1);
    });

    it('stops and drains once the health is repaired, resetting the burn timer', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 3, 100);
      run(fx, 4, 1000);
      expect(fx.snapshot()).toEqual({ burnMs: 0, fire: 0, smoke: 0, stage: 'ok' });
    });

    it('bounds the smoke pool', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      for (let i = 0; i < 200; i += 1) fx.update(0.1, 100);
      expect(fx.snapshot().smoke).toBeLessThanOrEqual(96);
      expect(fx.snapshot().fire).toBeLessThanOrEqual(48);
    });

    it('keeps already emitted smoke where it was when the aircraft moves on (parent space)', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 0.4, 100);
      const smoke = pointsOf(plane)[0];
      const x0 = smoke.geometry.attributes.position.getX(0);
      plane.position.x += 100;
      fx.update(0.001, 100);
      expect(smoke.geometry.attributes.position.getX(0)).toBeCloseTo(x0, 1);
      expect(smoke.matrix.elements[12]).toBeCloseTo(-100, 3);
    });

    it('removes its Points on dispose', () => {
      const { plane } = aircraft();
      const fx = new AircraftDamageFx(plane, 'rustler', fixedRandom);
      run(fx, 3, 100);
      fx.dispose();
      expect(pointsOf(plane)).toHaveLength(0);
      expect(fx.snapshot().smoke).toBe(0);
    });
  });
});

describe('AircraftVisual damage integration', () => {
  const rig = (): Object3D => {
    const root = new Object3D();
    const prop = new Object3D();
    prop.name = 'static_prop';
    root.add(prop);

    return root;
  };
  const base = { driven: true, gearRetracted: false, hydraWire: 0, throttle: 0 };

  describe('negative cases', () => {
    it('never creates the effect without a health or with a healthy one', () => {
      const visual = AircraftVisual.create(rig(), 'rustler') as AircraftVisual;
      visual.update(1, base);
      visual.update(1, { ...base, health: 1000 });
      expect(visual.damageSnapshot()).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('smokes from a damaged health input and disposes with the visual', () => {
      const root = rig();
      new Object3D().add(root);
      const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
      for (let i = 0; i < 50; i += 1) visual.update(0.02, { ...base, health: 100 });
      expect(visual.damageSnapshot()?.stage).toBe('smoke');
      expect(visual.damageSnapshot()?.smoke).toBeGreaterThan(0);
      visual.dispose();
      expect(visual.damageSnapshot()).toBeNull();
      expect(root.children.some((c) => c instanceof Points)).toBe(false);
    });
  });
});
