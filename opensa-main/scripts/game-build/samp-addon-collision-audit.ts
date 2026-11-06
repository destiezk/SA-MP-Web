import type { ColModel } from '@opensa/renderware/parsers/binary/col-types';

import { parseColLibrary, parseDffCollision } from '@opensa/renderware/parsers/binary/col';

import type { SampAssetPlan, SampProfileSource } from './samp-profile';

interface CollisionAudit {
  errors: { file: string; message: string }[];
  externalModels: number;
  limitations: string[];
  records: CollisionAuditRow[];
  summary: Record<'authoredUsable' | 'declared' | 'embedded' | 'emptyAuthored' | 'external' | 'noAuthoredCol', number>;
}

interface CollisionAuditRow {
  boxes: number;
  faces: number;
  id: number;
  model: string;
  source: string;
  sourceFile: null | string;
  spheres: number;
  usableAuthoredCollision: boolean;
}

/** Inspect authored primitives only. A missing COL is not accepted as decorative intent, and
 * rendering triangles are never counted as an authored collision model.
 */
export function auditSampAddonCollision(addon: SampProfileSource, plan: SampAssetPlan): CollisionAudit {
  const external = new Map<string, { file: string; model: ColModel }>();
  const errors: { file: string; message: string }[] = [];
  for (const file of addon.names.filter((name) => name.endsWith('.col'))) {
    try {
      for (const model of parseColLibrary(addon.get(file)!))
        if (!external.has(model.name.toLowerCase())) external.set(model.name.toLowerCase(), { file, model });
    } catch (error) {
      errors.push({ file, message: String(error) });
    }
  }
  const records = plan.records
    .filter((record) => record.category === 'addon-object')
    .map((record) => {
      const dff = record.files.find((file) => file.endsWith('.dff'))!;
      const library = external.get(record.model);
      let model = library?.model ?? null;
      let source = library ? 'external-col' : 'no-authored-col';
      try {
        if (!model) {
          model = parseDffCollision(addon.get(dff)!);
          if (model) source = 'dff-plugin';
        }
      } catch (error) {
        errors.push({ file: dff, message: String(error) });
        source = 'parse-error';
      }
      const boxes = model?.boxes.length ?? 0;
      const spheres = model?.spheres.length ?? 0;
      const faces = model?.faces.length ?? 0;

      return {
        boxes,
        faces,
        id: record.id,
        model: record.model,
        source,
        sourceFile: library?.file ?? (model ? dff : null),
        spheres,
        usableAuthoredCollision: boxes + spheres + faces > 0,
      };
    });

  return {
    errors,
    externalModels: external.size,
    limitations: [
      'No authored COL does not establish decorative intent; unsupported or absent collision remains explicit.',
      'COL1 is not decoded by the current parser; render-mesh fallback is not authored collision.',
    ],
    records,
    summary: {
      authoredUsable: records.filter((record) => record.usableAuthoredCollision).length,
      declared: records.length,
      embedded: records.filter((record) => record.source === 'dff-plugin').length,
      emptyAuthored: records.filter(
        (record) => ['dff-plugin', 'external-col'].includes(record.source) && !record.usableAuthoredCollision,
      ).length,
      external: records.filter((record) => record.source === 'external-col').length,
      noAuthoredCol: records.filter((record) => record.source === 'no-authored-col').length,
    },
  };
}
