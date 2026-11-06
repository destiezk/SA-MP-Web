import { describe, expect, it } from 'vitest';

import { auditSampAssets, type PackedAsset, type SampAssetPlan } from './game-build/samp-profile';
import { buildImportCoverage, type ImportBrowserEvidence, renderImportCoverageMarkdown } from './import-coverage-model';

const plan: SampAssetPlan = {
  files: ['car.dff', 'car.txd', 'boat.dff', 'boat.txd'],
  profile: 'samp-native-v1',
  records: [
    {
      category: 'vehicle',
      files: ['car.dff', 'car.txd'],
      id: 400,
      model: 'car',
      physics: 'generic-ground-system',
      txd: 'car',
      vehicleType: 'car',
    },
    {
      category: 'vehicle',
      files: ['boat.dff', 'boat.txd'],
      id: 430,
      model: 'boat',
      physics: 'boat-buoyancy-system',
      txd: 'boat',
      vehicleType: 'boat',
    },
    {
      category: 'native-object',
      files: ['missing.dff', 'missing.txd'],
      id: 100,
      model: 'missing',
      txd: 'missing',
      unsupported: 'missing-source-assets',
    },
  ],
  txdCycles: [],
};

function coverage(
  options: {
    evidence?: ImportBrowserEvidence;
    mismatch?: string;
    missing?: string;
    plan?: SampAssetPlan;
    unpacked?: string;
  } = {},
) {
  const sourcePlan = options.plan ?? plan;
  const sizeOf = (name: string): null | number => (name.startsWith('missing.') || name === options.missing ? null : 10);
  const packed = new Map<string, PackedAsset>(
    sourcePlan.files
      .filter((name) => name !== options.unpacked)
      .map((name) => [
        name,
        {
          bytes: name === options.mismatch ? 20 : 10,
          chunk: name.endsWith('.dff') ? 'models.zip' : 'textures.zip',
        },
      ]),
  );

  return buildImportCoverage({
    audits: [auditSampAssets(sourcePlan, sizeOf, packed)],
    browserEvidence: options.evidence,
    game: 'test',
    manifestSha256: 'current',
    packed,
    sourceSize: sizeOf,
  });
}

describe('GTA import coverage', () => {
  describe('negative cases', () => {
    it('does not equate dependency packing with model decoding or browser acceptance', () => {
      const report = coverage();
      expect(report.records[0]).toMatchObject({
        browserVerified: false,
        evidence: null,
        loadable: { state: 'dependencies-available-not-decoded', verified: false },
        packed: true,
      });
      expect(report.summary[1].browserVerified).toBe(0);
    });

    it('reports missing source dependencies and fails the gate', () => {
      const report = coverage({ missing: 'car.txd' });
      expect(report.validation.passed).toBe(false);
      expect(report.validation.missingSourceFiles).toEqual(['car.txd']);
      expect(report.records[0].loadable.state).toBe('unavailable');
    });

    it('reports missing packed dependencies separately', () => {
      const report = coverage({ unpacked: 'car.dff' });
      expect(report.validation.missingPackedFiles).toEqual(['car.dff']);
      expect(report.validation.missingSourceFiles).toEqual([]);
      expect(report.validation.passed).toBe(false);
    });

    it('reports mismatched ZIP entry sizes instead of accepting the model', () => {
      const report = coverage({ mismatch: 'car.dff' });
      expect(report.validation.sizeMismatchFiles).toEqual(['car.dff']);
      expect(report.records[0].packed).toBe(false);
    });

    it('retains source-incomplete exclusions without hiding them or failing eligible assets', () => {
      const report = coverage();
      expect(report.records[2]).toMatchObject({
        excludedReason: 'missing-source-assets',
        packed: false,
        runtime: { loaderConnected: false },
        sourceMissing: ['missing.dff', 'missing.txd'],
      });
      expect(report.validation).toMatchObject({ excludedRecords: 1, missingSourceFiles: [], passed: true });
    });

    it('does not infer per-asset browser acceptance or native behavior parity from a boat controller', () => {
      expect(coverage().records[1]).toMatchObject({
        browserRuntimeVerified: false,
        browserVerified: false,
        runtime: {
          loaderConnected: true,
          nativeBehaviorVerified: false,
          physics: 'boat-buoyancy-system',
          simulationConnected: true,
        },
      });
      expect(coverage().records[1].runtime.limitations[0]).toContain('parity is not established');
    });

    it('retains unimplemented specialized vehicle gaps separately from render availability', () => {
      const report = coverage({
        plan: {
          ...plan,
          records: [{ ...plan.records[1], physics: 'specialized-physics-unimplemented', vehicleType: 'plane' }],
        },
      });
      expect(report.records[0].runtime).toMatchObject({
        loaderConnected: true,
        nativeBehaviorVerified: false,
        physics: 'specialized-physics-unimplemented',
        simulationConnected: false,
      });
      expect(report.records[0].runtime.limitations[0]).toContain('not implemented');
    });

    it('rejects stale manifest evidence', () => {
      expect(() => coverage({ evidence: { assets: [], manifestSha256: 'old', schemaVersion: 1 } })).toThrow(
        'current manifest',
      );
    });

    it('rejects evidence for unknown IDs and missing assets', () => {
      const evidence: ImportBrowserEvidence = {
        assets: [{ category: 'vehicle', evidence: 'proof.json', id: 999, rendered: true, runtimeConnected: true }],
        manifestSha256: 'current',
        schemaVersion: 1,
      };
      expect(() => coverage({ evidence })).toThrow('unknown asset');
      expect(() =>
        coverage({ evidence: { ...evidence, assets: [{ ...evidence.assets[0], id: 400 }] }, unpacked: 'car.dff' }),
      ).toThrow('unavailable asset');
    });
  });

  describe('positive cases', () => {
    it('reports a connected partial-fidelity bike implementation independently of per-model verification', () => {
      const report = coverage({
        plan: {
          ...plan,
          records: [{ ...plan.records[0], id: 461, physics: 'two-wheel-balanced-system', vehicleType: 'bike' }],
        },
      });
      expect(report.records[0]).toMatchObject({
        browserRuntimeVerified: false,
        browserVerified: false,
        runtime: { nativeBehaviorVerified: false, physics: 'two-wheel-balanced-system', simulationConnected: true },
      });
      expect(report.records[0].runtime.limitations[0]).toContain('Two authored wheel contacts');
      expect(report.records[0].runtime.limitations[1]).toContain('rider fall-off');
    });

    it('lists dependencies, shared chunks and explicit runtime paths', () => {
      const report = coverage();
      expect(report.records[0].chunks).toEqual(['models.zip', 'textures.zip']);
      expect(report.files['car.dff']).toEqual({ chunk: 'models.zip', packedBytes: 10, sourceBytes: 10 });
      expect(report.records[0].runtime.path).toContain('loadVehicle');
    });

    it('accepts only named browser samples without extrapolating to other vehicles', () => {
      const report = coverage({
        evidence: {
          assets: [{ category: 'vehicle', evidence: 'proof.json', id: 400, rendered: true, runtimeConnected: true }],
          manifestSha256: 'current',
          schemaVersion: 1,
        },
      });
      expect(report.records[0]).toMatchObject({
        browserRuntimeVerified: true,
        browserVerified: true,
        evidence: 'proof.json',
        loadable: { state: 'browser-rendered', verified: true },
      });
      expect(report.records[1].browserVerified).toBe(false);
      expect(report.summary.find((row) => row.category === 'vehicle')?.browserVerified).toBe(1);
    });

    it('renders a readable report with availability caveats', () => {
      const markdown = renderImportCoverageMarkdown(coverage());
      expect(markdown).toContain('| vehicle | 2 | 0 | 2 | 2 | 0 |');
      expect(markdown).toContain('Dependency validation: **passed**');
      expect(markdown).toContain('Dependencies available means a loader can attempt loading');
      expect(markdown).toContain('| boat-buoyancy-system | 1 | 1 | 0 |');
      expect(markdown).toContain('Vehicle simulation capabilities (partial native fidelity)');
    });
  });
});
