import { WIDESCREEN_BOTTOM_BAR_FRACTION, WIDESCREEN_TOP_BAR_FRACTION } from '@opensa/game/plugins/mp/widescreen';
import { type CSSProperties, type ReactElement } from 'react';

const bar: CSSProperties = {
  background: '#000',
  left: 0,
  pointerEvents: 'none',
  position: 'absolute',
  right: 0,
};

/**
 * The script-widescreen black bars (CCamera::DrawBordersForWideScreen, Camera.cpp:1538): opaque black from the
 * top and bottom screen edges, sized by the native GetScreenRect offsets (see plugins/mp/widescreen.ts).
 */
export function WidescreenBars(): ReactElement {
  return (
    <>
      <div data-testid="widescreen-top" style={{ ...bar, height: `${WIDESCREEN_TOP_BAR_FRACTION * 100}%`, top: 0 }} />
      <div
        data-testid="widescreen-bottom"
        style={{ ...bar, bottom: 0, height: `${WIDESCREEN_BOTTOM_BAR_FRACTION * 100}%` }}
      />
    </>
  );
}
