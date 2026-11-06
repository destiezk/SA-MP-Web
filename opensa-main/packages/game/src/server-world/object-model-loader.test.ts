import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import {
  buildObjectModelCatalog,
  createObjectModelLoader,
  type ObjectModelCodecs,
  type ObjectModelSources,
  ObjectModelUnavailableError,
} from './object-model-loader';

/** Tiny in-test IDE text — `objs`, `anim` and `tobj` style rows (the real parser is renderware's,
 *  injected by the adapter; here a fixture parser stands in for it). */
const IDE_BARRIERS = ['objs', '968, barrierturn, CJ_BARR_SET_1, 60, 0', '970, fencesmallb, fences, 52, 4', 'end'].join(
  '\n',
);
const IDE_DYNAMIC = ['objs', '1431, DYN_BOX_PILE, BREAK_S_BOX, 50, 128', 'end'].join('\n');

function bytes(fill: number): ArrayBuffer {
  return new Uint8Array([fill, fill, fill]).buffer;
}

/** Codecs with the fixture parser and an assembly spy returning a marker group per byte pair. */
function codecs(seen?: [ArrayBuffer, ArrayBuffer][]): ObjectModelCodecs {
  return {
    assembleModel: (dff, txd): Group => {
      seen?.push([dff, txd]);
      const group = new Group();
      group.name = `built:${new Uint8Array(dff)[0]}:${new Uint8Array(txd)[0]}`;

      return group;
    },
    parseIdeObjects: fixtureParser,
  };
}

/** Minimal `objs`-row parser for the fixture texts (id, model, txd from the first three cells). */
function fixtureParser(text: string): { id: number; modelName: string; txdName: string }[] {
  return text
    .split('\n')
    .map((line) =>
      line
        .trim()
        .split(',')
        .map((cell) => cell.trim()),
    )
    .filter((cells) => cells.length >= 3 && Number.isFinite(Number(cells[0])))
    .map((cells) => ({ id: Number(cells[0]), modelName: cells[1], txdName: cells[2] }));
}

function packedFiles(): Record<string, ArrayBuffer | string> {
  return {
    'barrierturn.dff': bytes(1),
    'break_s_box.txd': bytes(7),
    'cj_barr_set_1.txd': bytes(2),
    'data/maps/generic/barriers.ide': IDE_BARRIERS,
    'data/maps/generic/dynamic2.ide': IDE_DYNAMIC,
    'dyn_box_pile.dff': bytes(3),
    'fences.dff': bytes(4),
    'fences.txd': bytes(5),
    'fencesmallb.dff': bytes(6),
  };
}

/** A packed-asset source over an in-memory file table (string = text, ArrayBuffer = binary). */
function sources(files: Record<string, ArrayBuffer | string>): ObjectModelSources {
  return {
    get: (name): ArrayBuffer | null => {
      const file = files[name];

      return file instanceof ArrayBuffer ? file : null;
    },
    getText: (name): null | string => {
      const file = files[name];

      return typeof file === 'string' ? file : null;
    },
    names: Object.keys(files),
  };
}

describe('buildObjectModelCatalog', () => {
  describe('negative cases', () => {
    it('skips a listed .ide whose text cannot be read (missing-file tolerance)', () => {
      const catalog = buildObjectModelCatalog(sources({ 'data/maps/generic/barriers.ide': bytes(0) }), fixtureParser);

      expect(catalog.size).toBe(0);
    });

    it('ignores packed files that are not .ide texts', () => {
      const catalog = buildObjectModelCatalog(sources({ 'barrierturn.dff': bytes(1) }), fixtureParser);

      expect(catalog.size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('keeps native IDs and models isolated from addon declaration and archive order', async () => {
      const files = {
        'samp/barrierturn.dff': bytes(9),
        'samp/cj_barr_set_1.txd': bytes(8),
        'samp/samp.ide': '968, barrierturn, CJ_BARR_SET_1\n19353, barrierturn, CJ_BARR_SET_1',
        ...packedFiles(),
      };
      const source = sources(files);
      const catalog = buildObjectModelCatalog(source, fixtureParser);
      expect(catalog.get(968)?.ideName).toBe('data/maps/generic/barriers.ide');
      expect(catalog.get(19353)?.assetPrefix).toBe('samp/');
      const load = createObjectModelLoader(source, codecs());
      expect((await load(968)).name).toBe('built:1:2');
      expect((await load(19353)).name).toBe('built:9:8');
    });

    it('borrows native loose TXDs when absent in the addon namespace', async () => {
      const load = createObjectModelLoader(
        sources({
          'models/particle.txd': bytes(6),
          'samp/bloodpool1.dff': bytes(8),
          'samp/samp.ide': '19836, bloodpool1, particle',
        }),
        codecs(),
      );
      expect((await load(19836)).name).toBe('built:8:6');
    });

    it('passes recursive TXD parents oldest first and terminates cycles', async () => {
      const assembled: ArrayBuffer[][] = [];
      const load = createObjectModelLoader(
        sources({ ...packedFiles(), 'grand.txd': bytes(5), 'parent.txd': bytes(4) }),
        {
          ...codecs(),
          assembleModel: (_dff, _txd, parents) => {
            assembled.push([...(parents ?? [])]);

            return new Group();
          },
          parseTxdParents: () =>
            new Map([
              ['cj_barr_set_1', 'parent'],
              ['grand', 'parent'],
              ['parent', 'grand'],
            ]),
        },
      );
      await load(968);
      expect(assembled.map((parents) => parents.map((parent) => new Uint8Array(parent)[0]))).toEqual([[5, 4]]);
    });

    it('catalogs ids from every packed .ide with their source file', () => {
      const catalog = buildObjectModelCatalog(sources(packedFiles()), fixtureParser);

      expect(catalog.get(968)).toEqual({
        id: 968,
        ideName: 'data/maps/generic/barriers.ide',
        modelName: 'barrierturn',
        txdName: 'CJ_BARR_SET_1',
      });
      expect(catalog.get(1431)).toEqual({
        id: 1431,
        ideName: 'data/maps/generic/dynamic2.ide',
        modelName: 'DYN_BOX_PILE',
        txdName: 'BREAK_S_BOX',
      });
    });

    it('keeps the first definition when ids repeat across .ide files', () => {
      const files = packedFiles();
      files['data/maps/other/override.ide'] = ['objs', '968, other_model, other_txd, 10, 0', 'end'].join('\n');
      const catalog = buildObjectModelCatalog(sources(files), fixtureParser);

      expect(catalog.get(968)!.modelName).toBe('barrierturn');
      expect(catalog.size).toBe(3);
    });
  });
});

describe('createObjectModelLoader', () => {
  describe('negative cases', () => {
    it('rejects an id no packed .ide defines', async () => {
      const loader = createObjectModelLoader(sources(packedFiles()), codecs());

      await expect(loader(19083)).rejects.toThrow('object model 19083 is not defined in any packed .ide');
      await expect(loader(19083)).rejects.toBeInstanceOf(ObjectModelUnavailableError);
    });

    it('rejects when the model dff is not packed', async () => {
      const files = packedFiles();
      delete files['barrierturn.dff'];
      const loader = createObjectModelLoader(sources(files), codecs());

      await expect(loader(968)).rejects.toThrow('asset not found: barrierturn.dff');
    });

    it('rejects when the model txd is not packed', async () => {
      const files = packedFiles();
      delete files['cj_barr_set_1.txd'];
      const loader = createObjectModelLoader(sources(files), codecs());

      await expect(loader(968)).rejects.toThrow('asset not found: cj_barr_set_1.txd');
    });

    it('rejects when no .ide is packed at all', async () => {
      const loader = createObjectModelLoader(sources({ 'barrierturn.dff': bytes(1) }), codecs());

      await expect(loader(968)).rejects.toThrow('not defined in any packed .ide');
    });
  });

  describe('positive cases', () => {
    it('allows an explicit request to retry a transient asset transfer without retrying every caller automatically', async () => {
      const files = packedFiles();
      let transfers = 0;
      const source: ObjectModelSources = {
        ...sources(files),
        ensure: (names): Promise<void> => {
          if (names.some((name) => name.endsWith('.dff')) && ++transfers === 1)
            return Promise.reject(new Error('temporary range failure'));

          return Promise.resolve();
        },
      };
      const loader = createObjectModelLoader(source, codecs());
      await expect(loader(968)).rejects.toThrow('temporary range failure');
      expect(transfers).toBe(1);
      await expect(loader(968)).resolves.toBeInstanceOf(Group);
      expect(transfers).toBe(2);
    });

    it('resolves an id to the assembled model (lowercased dff/txd lookups)', async () => {
      const seen: [ArrayBuffer, ArrayBuffer][] = [];
      const loader = createObjectModelLoader(sources(packedFiles()), codecs(seen));

      const model = await loader(968);

      expect(model).toBeInstanceOf(Group);
      expect(model.name).toBe('built:1:2');
      expect(seen).toHaveLength(1);
    });

    it('memoizes per id — one fetch + build, repeat callers get clones', async () => {
      const seen: [ArrayBuffer, ArrayBuffer][] = [];
      const loader = createObjectModelLoader(sources(packedFiles()), codecs(seen));

      const [first, second] = await Promise.all([loader(970), loader(970), loader(970)]);

      expect(seen).toHaveLength(1);
      expect(second).not.toBe(first);
    });

    it('builds each distinct id once and caches failures too', async () => {
      const seen: [ArrayBuffer, ArrayBuffer][] = [];
      const files = packedFiles();
      delete files['fences.txd']; // 970's txd is missing → permanent failure
      const loader = createObjectModelLoader(sources(files), codecs(seen));

      await expect(loader(970)).rejects.toThrow();
      await expect(loader(970)).rejects.toThrow();
      await loader(1431);

      expect(seen).toHaveLength(1); // only 1431's assembly ever ran
    });
  });
});
