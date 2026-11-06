import { type ReactElement, type ReactNode } from 'react';

import { type HudWidescreen, useWidescreen } from './hud-mp-hooks';

/**
 * Renders its children only while script widescreen is off (RPC 111). Used for HUD layers that live outside
 * `Hud`, like the radar: native CHud::Draw skips the radar while the camera is wide (Hud.cpp:346). The children
 * are unmounted, not just hidden.
 */
export function HiddenWhileWidescreen({
  children,
  widescreen,
}: {
  children: ReactNode;
  widescreen: HudWidescreen | null;
}): null | ReactElement {
  const wide = useWidescreen(widescreen);

  return wide ? null : <>{children}</>;
}
