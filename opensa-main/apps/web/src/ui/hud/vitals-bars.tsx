import type { ReactElement } from 'react';

export function boundedVital(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

/** CHud::RenderArmorBar (Hud.cpp:1604): the armour bar is skipped at 1 or less. */
const ARMOUR_BAR_FROM = 1;

/**
 * CHud::RenderHealthBar (Hud.cpp:1648-1650): below 10 health (the float is cast to int first) the bar is skipped
 * on frames where `EachFrames(8)` holds, so it blinks 8 frames off / 8 on (vitals.css times it at the 30 fps
 * `APP_MAX_FPS` cap). NaN is not low health.
 */
const LOW_HEALTH_BELOW = 10;

export function isLowHealth(health: number): boolean {
  return Number.isFinite(health) && Math.trunc(health) < LOW_HEALTH_BELOW;
}

/** Numeric values stay accessible while the familiar SA bars expose health and armour at a glance. */
export function VitalsBars({
  armour,
  breath = null,
  health,
}: {
  armour: number;
  breath?: null | number;
  health: number;
}): ReactElement {
  const hp = boundedVital(health);
  const ap = boundedVital(armour);

  return (
    <div className="sa-vitals" data-armour={ap} data-health={hp} data-testid="hud-vitals">
      {ap > ARMOUR_BAR_FROM && (
        <progress aria-label={`Armour ${Math.ceil(ap)}`} className="sa-armour-bar" max={100} value={ap} />
      )}
      <progress
        aria-label={`Health ${Math.ceil(hp)}`}
        className="sa-health-bar"
        data-blink={isLowHealth(health)}
        max={100}
        value={hp}
      />
      {breath !== null && (
        <progress
          aria-label={`Breath ${Math.ceil(boundedVital(breath * 100))}`}
          className="sa-breath-bar"
          max={100}
          value={boundedVital(breath * 100)}
        />
      )}
    </div>
  );
}
