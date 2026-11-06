import { Group, Object3D } from 'three';
import { describe, expect, it } from 'vitest';

import { parachuteLink, type ParachuteSnapshot } from '../character/parachute';

import { ParachuteCanopyPresentation } from './parachute-canopy';

function snapshot(overrides: Partial<ParachuteSnapshot> = {}): ParachuteSnapshot {
  return {
    clip: 'para_float',
    deployed: true,
    facing: 0,
    landing: null,
    openProgress: 1,
    phase: 'canopy',
    pitch: 0,
    sequence: 1,
    ...overrides,
  };
}

/** A deferred loader the test resolves by hand (the attachments loader clones lazily). */
function deferredHost(): { load: (modelId: number) => Promise<Object3D>; resolve: (model: Object3D) => void } {
  let resolveModel: (model: Object3D) => void = (): void => undefined;
  const load = (modelId: number): Promise<Object3D> =>
    new Promise((resolve, reject) => {
      expect(modelId).toBe(3131);
      resolveModel = resolve;
      void reject;
    });

  return { load, resolve: (model): void => resolveModel(model) };
}

describe('ParachuteCanopyPresentation', () => {
  it('stays hidden without a deployed snapshot and never attaches to a ped', () => {
    const canopy = new ParachuteCanopyPresentation();
    const ped = new Object3D();
    canopy.update(null, ped);
    expect(canopy.snapshot(ped).visible).toBe(false);
    expect(canopy.snapshot(ped).parentIsPedWrapper).toBe(false);
    expect(canopy.snapshot(ped).loadState).toBe('no-host');
  });

  it('attaches at the ped root with an identity binding and replays the scale ramp', () => {
    const canopy = new ParachuteCanopyPresentation();
    const ped = new Object3D();
    canopy.update(snapshot({ openProgress: 0 }), ped);
    expect(canopy.snapshot(ped).parentIsPedWrapper).toBe(true);
    expect(canopy.snapshot(ped).visible).toBe(false); // the model has not loaded yet (no host)
    canopy.update(snapshot({ openProgress: 0.5 }), ped);
    canopy.update(snapshot({ openProgress: 1 }), ped);
    expect(canopy.object.scale.x).toBe(1);
    expect(canopy.object.position.x).toBe(0);
    expect(canopy.object.position.y).toBe(0);
    expect(canopy.object.position.z).toBe(0);
    expect(canopy.object.rotation.x).toBe(0);
    expect(canopy.object.rotation.y).toBe(0);
    expect(canopy.object.rotation.z).toBe(0);
  });

  it('loads model 3131 through the registered link host and shows it only when ready', async () => {
    const host = deferredHost();
    parachuteLink.host = host;
    try {
      const canopy = new ParachuteCanopyPresentation();
      const ped = new Object3D();
      canopy.update(snapshot(), ped);
      expect(canopy.snapshot(ped).loadState).toBe('loading');
      host.resolve(new Group());
      await Promise.resolve();
      await Promise.resolve();
      canopy.update(snapshot(), ped); // the frame after the loader settled
      const row = canopy.snapshot(ped);
      expect(row.loadState).toBe('ready');
      expect(row.modelId).toBe(3131);
      expect(row.visible).toBe(true);
    } finally {
      parachuteLink.host = null;
    }
  });

  it('hides (keeping the model) when the descent ends and re-arms on a new sequence', async () => {
    const host = deferredHost();
    parachuteLink.host = host;
    try {
      const canopy = new ParachuteCanopyPresentation();
      const ped = new Object3D();
      canopy.update(snapshot(), ped);
      host.resolve(new Group());
      await Promise.resolve();
      await Promise.resolve();
      canopy.update(null, ped);
      expect(canopy.snapshot(ped).visible).toBe(false);
      expect(canopy.snapshot(ped).modelId).toBe(3131); // borrowed model retained for the next descent
      canopy.update(snapshot({ openProgress: 0.25, sequence: 2 }), ped);
      expect(canopy.snapshot(ped).visible).toBe(true);
      expect(canopy.object.scale.x).toBeCloseTo(0.25);
    } finally {
      parachuteLink.host = null;
    }
  });

  it('reports a failed load as missing and stays hidden — never a guessed model', async () => {
    parachuteLink.host = {
      load: (): Promise<Object3D> => Promise.reject(new Error('no such archive entry')),
    };
    try {
      const canopy = new ParachuteCanopyPresentation();
      const ped = new Object3D();
      canopy.update(snapshot(), ped);
      await Promise.resolve();
      await Promise.resolve();
      const row = canopy.snapshot(ped);
      expect(row.loadState).toBe('missing');
      expect(row.error).toBe('no such archive entry');
      expect(row.visible).toBe(false);
    } finally {
      parachuteLink.host = null;
    }
  });

  it('dispose detaches and refuses further updates', async () => {
    const host = deferredHost();
    parachuteLink.host = host;
    try {
      const canopy = new ParachuteCanopyPresentation();
      const ped = new Object3D();
      canopy.update(snapshot(), ped);
      canopy.dispose();
      host.resolve(new Group());
      await Promise.resolve();
      await Promise.resolve();
      canopy.update(snapshot(), ped);
      expect(canopy.snapshot(ped).visible).toBe(false);
      expect(canopy.snapshot(ped).loadState).toBe('no-host');
      expect(canopy.object.parent).toBeNull();
    } finally {
      parachuteLink.host = null;
    }
  });
});
