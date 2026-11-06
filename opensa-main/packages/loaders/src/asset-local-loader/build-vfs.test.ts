import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { CatalogEntry } from './build-vfs';

import { buildCatalog, CJ_ASSETS, groupOfName, readCatalogEntry } from './build-vfs';
import { fakeArchive, fakeInstall } from './test-utils';

async function catalogOf(...args: Parameters<typeof fakeInstall>): Promise<ReturnType<typeof buildCatalog>> {
  const source = fakeInstall(...args);

  return buildCatalog(source, await source.looseFiles());
}

describe('buildCatalog', () => {
  describe('negative cases', () => {
    it('does not expose PLAYER.IMG entries under bare names (only the scoped cj/ outfit)', async () => {
      const player = fakeArchive(['vest.dff', 'head.dff', 'hands.dff', 'jeans.dff', 'sneaker.dff', 'secret.dff']);
      const catalog = await catalogOf({ player });

      expect(catalog.has('vest.dff')).toBe(false);
      expect(catalog.has('secret.dff')).toBe(false);
      expect(catalog.has('cj/vest.dff')).toBe(true);
    });

    it('omits a cj/ file when PLAYER.IMG lacks it, instead of inventing it', async () => {
      const catalog = await catalogOf({ player: null });

      expect(catalog.has('cj/head.dff')).toBe(false);
      expect(catalog.has('cj/player.dff')).toBe(true); // native one still resolves from gta3.img
    });

    it('lets gta3.img win over gta_int.img for a name both contain', async () => {
      const gta3 = fakeArchive({ 'both.dff': new Uint8Array([1]) });
      const gtaInt = fakeArchive({ 'both.dff': new Uint8Array([2, 2]) });
      const catalog = await catalogOf({ gta3, gtaInt });

      expect((catalog.get('both.dff') as Extract<CatalogEntry, { kind: 'img' }>).archive).toBe(gta3);
    });
  });

  describe('positive cases', () => {
    it('catalogues EVERY gta3/gta_int entry (not only map-placed ones) plus loose files by path', async () => {
      const gta3 = fakeArchive(['cj.dff', 'unplaced_skin.dff', 'unplaced_skin.txd', 'la.col']);
      const catalog = await catalogOf({ gta3 });

      expect([...catalog.keys()]).toEqual(
        expect.arrayContaining(['unplaced_skin.dff', 'unplaced_skin.txd', 'la.col', 'int_room.dff', 'data/gta.dat']),
      );
    });

    it('adds cutscene.img names at the lowest priority (gta3/gta_int win, new names appear)', async () => {
      const cutscene = fakeArchive({ 'admiral.txd': new Uint8Array([9]), 'csammobox.txd': new Uint8Array([9]) });
      const catalog = await catalogOf({ cutscene });

      expect(catalog.has('csammobox.txd')).toBe(true);
      expect((catalog.get('admiral.txd') as Extract<CatalogEntry, { kind: 'img' }>).archive).not.toBe(cutscene);
    });

    it('records IMG entry sizes from the directory without reading bytes', async () => {
      const gta3 = fakeArchive({ 'big.dff': new Uint8Array(4096) });
      const read = vi.spyOn(gta3, 'read');
      const catalog = await catalogOf({ gta3 });

      expect(catalog.get('big.dff')).toMatchObject({ kind: 'img', size: 4096 });
      expect(read).not.toHaveBeenCalled();
    });

    it('namespaces SA-MP addon archives under samp/ with first-archive-wins precedence', async () => {
      const first = fakeArchive({ 'lapdna.dff': new Uint8Array([1]) });
      const second = fakeArchive({ 'lapdna.dff': new Uint8Array([2]), 'other.dff': new Uint8Array([3]) });
      const catalog = await catalogOf({ addon: [first, second] });

      expect((catalog.get('samp/lapdna.dff') as Extract<CatalogEntry, { kind: 'img' }>).archive).toBe(first);
      expect(catalog.has('samp/other.dff')).toBe(true);
      expect(catalog.has('lapdna.dff')).toBe(false);
    });

    it('lets a loose samp/ file override the addon archive entry', async () => {
      const addon = fakeArchive({ 'x.dff': new Uint8Array([1]) });
      const catalog = await catalogOf({ addon: [addon], loose: { 'samp/x.dff': 'loose' } });

      expect(catalog.get('samp/x.dff')).toEqual({ kind: 'loose', path: 'samp/x.dff' });
    });

    it('serves CJ native player.dff from gta3.img and the clothing from player.img', async () => {
      const catalog = await catalogOf();

      expect(catalog.get('cj/player.dff')).toMatchObject({ entry: 'player.dff', kind: 'img' });
      expect(CJ_ASSETS.every((asset) => catalog.has(asset.name))).toBe(true);
    });

    it('gives loose vehicles/ and player/ files a bare alias that overrides the IMG entry', async () => {
      const catalog = await catalogOf({ loose: { 'vehicles/admiral.dff': 'mod' } });

      expect(catalog.get('admiral.dff')).toEqual({ kind: 'loose', path: 'vehicles/admiral.dff' });
      expect(catalog.get('admiral.txd')).toMatchObject({ kind: 'img' }); // untouched
    });
  });
});

describe('groupOfName', () => {
  describe('positive cases', () => {
    it.each([
      ['data/gta.dat', 'data'],
      ['audio/sfx/feet', 'audio'],
      ['admiral.dff', 'models'],
      ['la.col', 'models'],
      ['admiral.txd', 'textures'],
      ['lae.ipl', 'others'],
    ])('%s → %s', (name, group) => {
      expect(groupOfName(name)).toBe(group);
    });
  });
});

describe('readCatalogEntry', () => {
  describe('negative cases', () => {
    it('throws a named error when the archive no longer has the entry', async () => {
      const source = fakeInstall();
      const gone: CatalogEntry = { archive: fakeArchive([]), entry: 'gone.dff', kind: 'img', size: 0 };

      await expect(readCatalogEntry(source, 'gone.dff', gone)).rejects.toThrow(/gone\.dff/);
    });

    it('propagates a missing loose file error', async () => {
      await expect(readCatalogEntry(fakeInstall(), 'nope', { kind: 'loose', path: 'data/nope.dat' })).rejects.toThrow(
        /loose file not found/,
      );
    });
  });

  describe('positive cases', () => {
    it('reads archive and loose entries', async () => {
      const source = fakeInstall({ gta3: fakeArchive({ 'a.dff': new Uint8Array([9, 8]) }) });
      const catalog = buildCatalog(source, ['data/gta.dat']);

      expect([...(await readCatalogEntry(source, 'a.dff', catalog.get('a.dff')!))]).toEqual([9, 8]);
      expect((await readCatalogEntry(source, 'data/gta.dat', catalog.get('data/gta.dat')!)).length).toBe(0);
    });
  });
});

describe('CJ_ASSETS drift guard', () => {
  describe('positive cases', () => {
    it('matches CJ_DEFAULT_ASSETS in the game package (names, archives, files)', () => {
      const text = readFileSync(resolve(__dirname, '../../../game/src/adapters/gta-sa-cj-assets.ts'), 'utf8');
      const parsed = [...text.matchAll(/archive: '(\w+)', file: '([\w.]+)', name: '([\w./]+)'/g)].map((match) => ({
        archive: match[1],
        file: match[2],
        name: match[3],
      }));

      expect(parsed).toEqual(CJ_ASSETS.map((asset) => ({ ...asset })));
    });
  });
});
