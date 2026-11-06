import { buildWorldGrid, type IdeObjectDef, type IplInstance, type MapDefinitions } from '@opensa/renderware';
import { describe, expect, it } from 'vitest';

import { cellAssetNames } from './gta-sa-demand-assets';

function definition(id: number, modelName: string, txdName = 'child', anim?: string): IdeObjectDef {
  return { anim, drawDistance: 100, flags: 0, id, modelName, txdName };
}

function definitions(): MapDefinitions {
  return {
    catalog: new Map([
      [1, definition(1, 'House')],
      [2, definition(2, 'lodHouse', 'lodtex')],
      [3, definition(3, 'Door', 'child', 'DoorAnim')],
      [4, definition(4, 'InteriorShell')],
      [5, definition(5, 'SharedShell')],
    ]),
    imgDirs: [],
    instances: [instance(1), instance(1), instance(2), instance(3), instance(4, 5), instance(5, 13), instance(6)],
    timedCatalog: new Map([[6, { ...definition(6, 'TimedWindow', 'night'), time: { off: 6, on: 18 } }]]),
    txdParents: new Map([
      ['child', 'parent'],
      ['parent', 'root'],
    ]),
  };
}

function instance(id: number, interior = 0): IplInstance {
  return { id, interior, lod: -1, modelName: `model${id}`, position: [10, 10, 10], rotation: [0, 0, 0, 1] };
}

describe('cell demand dependencies', () => {
  describe('negative cases', () => {
    it('does not request assets outside the requested cell', () => {
      const defs = definitions();
      expect(cellAssetNames(defs, buildWorldGrid(defs, 100), 99, 99, false)).toEqual([]);
    });

    it('does not invent a model for an instance missing from both catalogs', () => {
      const defs = definitions();
      const grid = new Map([['0,0', { cx: 0, cy: 0, hd: [instance(999)], lod: [] }]]);
      expect(cellAssetNames(defs, grid, 0, 0, false)).toEqual([]);
    });

    it('does not mix LOD assets into HD demand or interior assets into exterior demand', () => {
      const defs = definitions();
      const names = cellAssetNames(defs, buildWorldGrid(defs, 100), 0, 0, false);
      expect(names).not.toContain('lodhouse.dff');
      expect(names).not.toContain('interiorshell.dff');
    });
  });

  describe('positive cases', () => {
    it('includes HD models, every texture ancestor and named animation once', () => {
      const defs = definitions();
      expect(cellAssetNames(defs, buildWorldGrid(defs, 100), 0, 0, false)).toEqual([
        'house.dff',
        'child.txd',
        'parent.txd',
        'root.txd',
        'door.dff',
        'dooranim.ifp',
        'sharedshell.dff',
        'timedwindow.dff',
        'night.txd',
      ]);
    });

    it('requests only the selected LOD ring dependencies', () => {
      const defs = definitions();
      expect(cellAssetNames(defs, buildWorldGrid(defs, 100), 0, 0, true)).toEqual(['lodhouse.dff', 'lodtex.txd']);
    });

    it('uses interior grid selection with wildcard shared assets and inherited textures', () => {
      const defs = definitions();
      expect(cellAssetNames(defs, buildWorldGrid(defs, 100, 5), 0, 0, false)).toEqual([
        'interiorshell.dff',
        'child.txd',
        'parent.txd',
        'root.txd',
        'sharedshell.dff',
      ]);
    });
  });
});
