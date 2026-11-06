import { describe, expect, it } from 'vitest';

import {
  classifyComponentName,
  FIRST_COMPONENT_ID,
  isComponentValidForModel,
  isRenderablePlacement,
  LAST_COMPONENT_ID,
  linkedComponentOf,
  placementKeyOf,
  tuningComponentOf,
} from './tuning-catalog';

describe('tuning catalog', () => {
  describe('negative cases', () => {
    it.each([999, 1194, 0, -1, 1000.5, Number.NaN, Number.POSITIVE_INFINITY])('has no component %s', (id) => {
      expect(tuningComponentOf(id)).toBeNull();
    });

    it('has no native prefix rule for a non-component name', () => {
      expect(classifyComponentName('sultan')).toBeNull();
      expect(classifyComponentName('')).toBeNull();
      expect(classifyComponentName('xspl_b_mar_m')).toBeNull();
    });

    it('has no link partner for an unlinked or unknown component', () => {
      expect(linkedComponentOf(1008)).toBeNull();
      expect(linkedComponentOf(5)).toBeNull();
    });

    it('rejects a component the model row does not list (an elegy exhaust on a sultan)', () => {
      expect(isComponentValidForModel('sultan', 1034)).toBe(false);
    });

    it('rejects everything for a model without a carmods row and for an unknown model', () => {
      expect(isComponentValidForModel('bus', 1008)).toBe(false);
      expect(isComponentValidForModel('nosuchcar', 1008)).toBe(false);
      expect(isComponentValidForModel('nosuchcar', 1086)).toBe(false);
    });

    it('rejects nitro on a model whose row lacks it (buffalo has only the small bottle)', () => {
      expect(isComponentValidForModel('buffalo', 1008)).toBe(false);
    });

    it('rejects a wheel outside the model wheel set and an unknown component id', () => {
      expect(isComponentValidForModel('sultan', 1025)).toBe(false);
      expect(isComponentValidForModel('sultan', 4242)).toBe(false);
    });

    it('does not draw stereo or hydraulics (state only: no native atomic) or an unmapped name', () => {
      expect(isRenderablePlacement(tuningComponentOf(1086)!.placement)).toBe(false);
      expect(isRenderablePlacement(tuningComponentOf(1087)!.placement)).toBe(false);
      expect(isRenderablePlacement(null)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('draws the 17 wheel components', () => {
      const wheels = [1025, ...Array.from({ length: 13 }, (_, index) => 1073 + index), 1096, 1097, 1098];

      expect(wheels).toHaveLength(17);
      for (const id of wheels) {
        expect(tuningComponentOf(id)?.placement).toEqual({ kind: 'wheel' });
        expect(isRenderablePlacement(tuningComponentOf(id)!.placement)).toBe(true);
      }
    });

    it('has one row for every id 1000-1193 and every row has a native placement', () => {
      for (let id = FIRST_COMPONENT_ID; id <= LAST_COMPONENT_ID; id++) {
        const component = tuningComponentOf(id);
        expect(component?.id).toBe(id);
        expect(component?.placement).not.toBeNull();
      }
    });

    it('maps names to the native upgrade frames and replaced nodes', () => {
      expect(tuningComponentOf(1000)?.placement).toEqual({ carMod: 6, frame: 'ug_spoiler', kind: 'upgrade' });
      expect(tuningComponentOf(1008)?.placement).toEqual({ carMod: 15, frame: 'ug_nitro', kind: 'upgrade' });
      expect(tuningComponentOf(1006)?.placement).toEqual({ carMod: 14, frame: 'ug_roof', kind: 'upgrade' });
      expect(tuningComponentOf(1004)?.placement).toEqual({ carMod: 0, frame: 'ug_bonnet', kind: 'upgrade' });
      expect(tuningComponentOf(1143)?.placement).toEqual({ carMod: 1, frame: 'ug_bonnet_left', kind: 'upgrade' });
      expect(tuningComponentOf(1109)?.placement).toEqual({ carMod: 11, frame: 'ug_backbullbar', kind: 'upgrade' });
      expect(tuningComponentOf(1028)?.placement).toEqual({ kind: 'replace', node: 'exhaust', nodeId: 19 });
      expect(tuningComponentOf(1117)?.placement).toEqual({ kind: 'replace', node: 'bump_front', nodeId: 12 });
      expect(tuningComponentOf(1140)?.placement).toEqual({ kind: 'replace', node: 'bump_rear', nodeId: 13 });
      expect(tuningComponentOf(1100)?.placement).toEqual({ kind: 'replace', node: 'misc_c', nodeId: 22 });
      expect(tuningComponentOf(1025)?.placement).toEqual({ kind: 'wheel' });
      expect(tuningComponentOf(1086)?.placement).toEqual({ carMod: 17, feature: 'stereo', kind: 'state' });
      expect(tuningComponentOf(1087)?.placement).toEqual({ carMod: 16, feature: 'hydraulics', kind: 'state' });
    });

    it('keeps the longer `bntl_` prefix apart from `bnt_` and reads `wg_r` without an underscore', () => {
      expect(classifyComponentName('bnt_b_sc_m')).toMatchObject({ frame: 'ug_bonnet' });
      expect(classifyComponentName('bntl_b_ov')).toMatchObject({ frame: 'ug_bonnet_left' });
      expect(classifyComponentName('wg_r_b_ssk')).toMatchObject({ frame: 'ug_wing_right' });
    });

    it('links the left and right side skirts both ways (carmods.dat link section)', () => {
      expect(linkedComponentOf(1026)).toBe(1027);
      expect(linkedComponentOf(1027)).toBe(1026);
      expect(linkedComponentOf(1007)).toBe(1017);
    });

    it('gives one placement key per upgrade frame, replaced node, wheels and feature', () => {
      expect(placementKeyOf(tuningComponentOf(1000)!.placement!)).toBe('ug_spoiler');
      expect(placementKeyOf(tuningComponentOf(1028)!.placement!)).toBe('exhaust');
      expect(placementKeyOf(tuningComponentOf(1025)!.placement!)).toBe('wheel');
      expect(placementKeyOf(tuningComponentOf(1086)!.placement!)).toBe('stereo');
    });

    it('accepts listed components, linked partners, wheel-set wheels and the always-on stereo/hydraulics', () => {
      expect(isComponentValidForModel('sultan', 1026)).toBe(true);
      expect(isComponentValidForModel('sultan', 1027)).toBe(true);
      expect(isComponentValidForModel('sultan', 1008)).toBe(true);
      expect(isComponentValidForModel('sultan', 1086)).toBe(true);
      expect(isComponentValidForModel('sultan', 1087)).toBe(true);
      expect(isComponentValidForModel('sultan', 1073)).toBe(true);
      expect(isComponentValidForModel('elegy', 1034)).toBe(true);
      expect(isComponentValidForModel('SULTAN', 1026)).toBe(true);
    });
  });
});
