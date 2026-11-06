import type { RadarRaster } from '@opensa/game/radar/types';

import { sampWeaponId } from '@opensa/game/plugins/mp/class-weapons';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import { rasterCanvas } from '../radar/raster-canvas';

export type WeaponIconLoader = (weaponId: number) => Promise<null | RadarRaster>;

export function WeaponIcon({ load, name }: { load: null | WeaponIconLoader; name: null | string }): ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState(false);
  const id = weaponIconId(name);
  useEffect(() => {
    let disposed = false;
    setLoaded(false);
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!load || id === null || !context || !canvas) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    void load(id)
      .then((raster) => {
        if (disposed || raster === null) return;
        context.drawImage(rasterCanvas(raster), 0, 0, canvas.width, canvas.height);
        setLoaded(true);
      })
      .catch(() => {
        /* An unpacked model keeps the text fallback. */
      });

    return (): void => {
      disposed = true;
    };
  }, [id, load]);

  return (
    <span
      className="sa-weapon-icon"
      data-icon-state={loaded ? 'loaded' : 'fallback'}
      data-testid="weapon-icon"
      data-weapon-id={id ?? 'unsupported'}
    >
      <canvas aria-label={name ?? 'Unarmed'} height={64} hidden={!loaded} ref={ref} role="img" width={64} />
      {!loaded && (
        <span aria-label={name ?? 'Unarmed'} className="sa-weapon-fallback">
          {name === null ? '✊' : '?'}
        </span>
      )}
    </span>
  );
}

/** Name comes from WeaponSystem's weapon.dat tokens: every firearm and non-firearm weapon (ids 1-18, 22-46). */
export function weaponIconId(name: null | string): null | number {
  return name === null ? 0 : (sampWeaponId(name) ?? null);
}
