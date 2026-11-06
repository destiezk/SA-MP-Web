import type { NativeTextRenderFn } from '@opensa/game/textdraws/native-text-render';

import { type CSSProperties, type ReactElement, useEffect, useRef, useState } from 'react';

import { HudNativeGlyph, hudVehicleRequest, hudZoneRequest } from './hud-native-glyph';
import {
  createPlaceNames,
  type PlaceNameAlphas,
  type PlaceNames,
  placeNamesActive,
  stepPlaceNames,
} from './place-names';
import './place-names.css';

/**
 * The area-name and vehicle-name labels. The fade state machine (place-names.ts) runs per animation frame only
 * while a label is up or a new name is waiting to start; opacity is written straight to the two elements, so a
 * fade re-renders nothing, and React only sees the text change.
 */
export function PlaceNameLabels({
  aircraft,
  hidden = false,
  messageUp,
  nativeText = null,
  outline,
  vehicle,
  viewport,
  zone,
}: {
  /** The player is in a plane or helicopter: the area name is not shown. */
  aircraft: boolean;
  /** Widescreen (RPC 111): nothing is drawn and the fade states stay frozen, like the native HUD that skips both labels. */
  hidden?: boolean;
  /** A bottom-right / white middle game text is up: the area name fades out. */
  messageUp: boolean;
  /**
   * The fonts.txd atlas renderer (the HUD's warmed lazy one): a non-null answer replaces the web-font
   * text with one atlas bitmap per label (Hud.cpp scales: GOTHIC 1.2x1.9 area, MENU 1.0x1.5 vehicle).
   * Null answers keep the web font, per label.
   */
  nativeText?: NativeTextRenderFn | null;
  /** Font family and black edge shared with the other HUD text. */
  outline: CSSProperties;
  /** The vehicle name, or null on foot. */
  vehicle: null | string;
  /** The screen in CSS px (the native bitmap's design-grid stretch). */
  viewport?: { height: number; width: number };
  /** The district name at the player, '' when in no zone. */
  zone: string;
}): ReactElement {
  const names = useRef<PlaceNames>(createPlaceNames());
  const zoneElement = useRef<HTMLDivElement>(null);
  const vehicleElement = useRef<HTMLDivElement>(null);
  const [text, setText] = useState({ vehicle: '', zone: '' });

  useEffect(() => {
    const state = names.current;
    if (hidden) {
      if (zoneElement.current) zoneElement.current.style.opacity = '0';
      if (vehicleElement.current) vehicleElement.current.style.opacity = '0';

      return;
    }
    const input = { aircraft, messageUp, vehicle, zone };
    let previous = performance.now();
    let frame = 0;
    const paint = (alphas: PlaceNameAlphas): void => {
      if (zoneElement.current) zoneElement.current.style.opacity = String(alphas.zone);
      if (vehicleElement.current) vehicleElement.current.style.opacity = String(alphas.vehicle);
      setText((shown) =>
        shown.zone === state.zone.printed && shown.vehicle === state.vehicle.printed
          ? shown
          : { vehicle: state.vehicle.printed, zone: state.zone.printed },
      );
    };
    const tick = (now: number): void => {
      paint(stepPlaceNames(state, { ...input, dtMs: now - previous }));
      previous = now;
      frame = placeNamesActive(state, input) ? requestAnimationFrame(tick) : 0;
    };
    frame = requestAnimationFrame(tick);

    return (): void => cancelAnimationFrame(frame);
  }, [aircraft, hidden, messageUp, vehicle, zone]);

  // Both bitmaps render the machine's PRINTED name, so a switch keeps the old label up (as its own
  // glyphs) while it fades out, exactly like the web-font path. Empty printed names = no label up.
  const zoneGlyphs =
    nativeText === null || text.zone === '' || viewport === undefined
      ? null
      : nativeText(hudZoneRequest(text.zone, viewport));
  const vehicleGlyphs =
    nativeText === null || text.vehicle === '' || viewport === undefined
      ? null
      : nativeText(hudVehicleRequest(text.vehicle, viewport));

  return (
    <>
      <div className="sa-hud-vehicle" data-testid="hud-vehicle-name" ref={vehicleElement} style={outline}>
        {vehicleGlyphs === null ? text.vehicle : <HudNativeGlyph glyphs={vehicleGlyphs} />}
      </div>
      <div className="sa-hud-zone" data-testid="hud-zone-name" ref={zoneElement} style={outline}>
        {zoneGlyphs === null ? text.zone : <HudNativeGlyph bottom glyphs={zoneGlyphs} />}
      </div>
    </>
  );
}
