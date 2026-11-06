import { isRcHeli } from './aircraft-visual-rules';
import { vehicleKind } from './vehicle-kind';

/** Aircraft, trains and trailers remain renderable, with driving outside this controller set. */
export function spawnableVehicleModels(
  definitions: Iterable<{ model: string; txd: string; type: string }>,
  names: readonly string[],
): string[] {
  const available = new Set(names.map((name) => name.toLowerCase()));
  const hasAsset = (name: string): boolean => available.has(name) || available.has(`vehicles/${name}`);

  return [...definitions]
    .filter(
      (def) =>
        vehicleKind(def.type) !== 'unsupported' &&
        def.type !== 'train' && // renderable (vehicleKind supports it) but not drivable from this menu
        !isRcHeli(def.model.toLowerCase()) &&
        hasAsset(`${def.model.toLowerCase()}.dff`) &&
        hasAsset(`${def.txd.toLowerCase()}.txd`),
    )
    .map((def) => def.model.toLowerCase())
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Spawnable vehicle model names from the asset file list — the `vehicles/<model>.dff` basenames
 * (lowercased, deduped, sorted). Lets the debug menu list every car the loaded game ships (each
 * variant has its own `vehicles/` folder) without a hardcoded per-car list.
 */
export function vehicleModelsFromNames(names: readonly string[]): string[] {
  const models = new Set<string>();
  for (const name of names) {
    const match = /^vehicles\/(.+)\.dff$/i.exec(name);
    if (match) {
      models.add(match[1].toLowerCase());
    }
  }

  return [...models].sort((a, b) => a.localeCompare(b));
}
