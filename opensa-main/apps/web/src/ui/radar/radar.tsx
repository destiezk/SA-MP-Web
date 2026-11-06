import type { Game } from '@opensa/game';
import type { RadarRaster } from '@opensa/game/radar/types';

import { frameSection } from '@opensa/game/diagnostics/frame-stats';
import { radarSpriteName } from '@opensa/game/radar/sprites';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { Vector3 } from 'three';

import {
  drawRadar,
  RADAR_CANVAS_SIZE,
  RADAR_CANVAS_UNITS,
  type RadarImages,
  radarPixelsPerUnit,
  type RadarView,
} from './draw-radar';
import { type RadarFrame, radarFrame, type RadarSource } from './radar-state';
import { forEachTileInRange } from './radar-tiles';
import { rasterCanvas } from './raster-canvas';
import '../hud/native-units.css';
import './radar.css';

export interface RadarAssets {
  loadHudTextures(): Promise<ReadonlyMap<string, RadarRaster>>;
  loadRadarTile(index: number): Promise<null | RadarRaster>;
}
export type RadarDiagnostics = RadarFrame & {
  hudTexturesLoaded: number;
  tiles: { failed: number[]; loaded: number[]; requested: number[] };
};

/** Data poll cadence: tracked pools, blips, tile requests. The view repaints on its own, per animation frame, when a heading moves. */
const POLL_MS = 100;

/**
 * A heading change below this (radians) is not repainted on an animation frame: 0.0005 rad moves the rim by well under a
 * quarter of a pixel even at the largest backing store (6 px/unit, 47 units radius). It is measured against the heading last
 * DRAWN, so slow drift cannot accumulate unseen; polls, tile and texture arrivals always repaint.
 */
const HEADING_EPSILON = 0.0005;

/**
 * Camera-relative radar. Streamed renderer entities and packet-208 markers contribute player blips.
 * The data (frame, blips, tile requests) is polled at 10 Hz; the camera and player headings are read every
 * animation frame and the last polled frame is redrawn turned by the change, so rotation is as smooth as the
 * display. The per-frame path only reads the two headings and repaints when one changed (or a poll/tile landed).
 */
export function Radar({
  assets,
  game,
  source,
}: {
  assets: RadarAssets;
  game: Game;
  source: RadarSource;
}): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [interior, setInterior] = useState(0);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const modes = { flyCamera: false, mapViewer: false };
    const offMap = game.events.on('map-viewer', (event) => {
      modes.mapViewer = event.enabled;
    });
    const offFly = game.events.on('fly-camera', (event) => {
      modes.flyCamera = event.enabled;
    });
    const tiles = new Map<number, CanvasImageSource>();
    const sprites = new Map<number, CanvasImageSource>();
    const hud: NonNullable<RadarImages['hud']> = {};
    const images: RadarImages = { hud, sprites, tiles };
    const requested = new Set<number>();
    const failed = new Set<number>();
    const direction = new Vector3(); // reused by every camera read: the animation-frame path allocates nothing
    const view: RadarView = { cameraHeadingRadians: 0, playerHeadingRadians: 0 };
    let hudTexturesLoaded = 0;
    let disposed = false;
    let polled: null | RadarFrame = null;
    let stale = true; // a poll, a texture or a tile changed what is drawn
    let drawnCamera = Number.NaN;
    let drawnPlayer = Number.NaN;
    let animationFrame = 0;
    const frameOf = (): RadarFrame =>
      radarFrame(
        { ...source.read(), cameraHeadingRadians: cameraHeadingOf(game, direction) },
        modes,
        performance.now(),
      );
    // The diagnostic copies are built only when a caller asks (harness / devtools), never per paint.
    const snapshot = (): RadarDiagnostics => ({
      ...frameOf(),
      hudTexturesLoaded,
      tiles: { failed: [...failed], loaded: [...tiles.keys()], requested: [...requested] },
    });
    const diagnostic = { snapshot };
    const target = window as unknown as { __opensaRadar?: { snapshot(): RadarDiagnostics } };
    target.__opensaRadar = diagnostic;
    void assets
      .loadHudTextures()
      .then((textures) => {
        if (disposed) return;
        hudTexturesLoaded = textures.size;
        for (let id = 0; id < 64; id++) {
          const name = radarSpriteName(id);
          const raster = name === null ? undefined : textures.get(name.toLowerCase());
          if (raster !== undefined) sprites.set(id, rasterCanvas(raster));
        }
        // hud.txd names (lower-cased by the loader): player blip, (N) blip and the radar ring quarter.
        const centre = textures.get('radar_centre');
        const north = textures.get('radar_north');
        const ring = textures.get('radardisc');
        if (centre !== undefined) hud.centre = rasterCanvas(centre);
        if (north !== undefined) hud.north = rasterCanvas(north);
        if (ring !== undefined) hud.ring = blackSilhouette(ring);
        stale = true;
      })
      .catch(() => {
        /* Authored sprite absence keeps the coloured geometric blip. */
      });
    const repaint = (): void => {
      if (polled === null) return;
      view.cameraHeadingRadians = cameraHeadingOf(game, direction);
      view.playerHeadingRadians = source.heading?.() ?? polled.headingRadians;
      if (
        !stale &&
        Math.abs(view.cameraHeadingRadians - drawnCamera) < HEADING_EPSILON &&
        Math.abs(view.playerHeadingRadians - drawnPlayer) < HEADING_EPSILON
      ) {
        return;
      }
      stale = false;
      drawnCamera = view.cameraHeadingRadians;
      drawnPlayer = view.playerHeadingRadians;
      drawRadar(context, polled, images, canvas.width, canvas.height, view);
    };
    const requestTile = (index: number): void => {
      if (requested.has(index)) return;
      requested.add(index);
      void assets
        .loadRadarTile(index)
        .then((raster) => {
          if (disposed) return;
          if (raster === null) failed.add(index);
          else tiles.set(index, rasterCanvas(raster));
          stale = true;
        })
        .catch(() => {
          if (!disposed) failed.add(index);
        });
    };
    const poll = (): void => {
      const frame = frameOf();
      polled = frame;
      setVisible(frame.visible);
      setInterior(frame.interior);
      if (frame.visible && frame.interior === 0) {
        forEachTileInRange(frame.origin.x, frame.origin.y, frame.range, requestTile);
      }
      // Backing store follows the CSS box x devicePixelRatio (resizing clears it; the repaint below refills it).
      const pxPerUnit = radarPixelsPerUnit(canvas.clientWidth, window.devicePixelRatio);
      if (canvas.width !== RADAR_CANVAS_UNITS.width * pxPerUnit) {
        canvas.width = RADAR_CANVAS_UNITS.width * pxPerUnit;
        canvas.height = RADAR_CANVAS_UNITS.height * pxPerUnit;
      }
      stale = true;
      repaint();
    };
    const animate = (): void => {
      frameSection('radar.repaint', repaint);
      animationFrame = requestAnimationFrame(animate);
    };
    const timedPoll = (): void => frameSection('radar.poll', poll);
    timedPoll();
    const timer = window.setInterval(timedPoll, POLL_MS);
    animationFrame = requestAnimationFrame(animate);

    return (): void => {
      disposed = true;
      window.clearInterval(timer);
      cancelAnimationFrame(animationFrame);
      offMap();
      offFly();
      if (target.__opensaRadar === diagnostic) delete target.__opensaRadar;
      context.clearRect(0, 0, canvas.width, canvas.height);
      tiles.clear();
      sprites.clear();
      delete hud.centre;
      delete hud.north;
      delete hud.ring;
    };
  }, [assets, game, source]);

  return (
    <div className="sa-radar" data-testid="radar" hidden={!visible}>
      <canvas
        aria-label="Radar: players, map icons and checkpoints"
        data-testid="radar-canvas"
        height={RADAR_CANVAS_SIZE.height}
        ref={canvasRef}
        width={RADAR_CANVAS_SIZE.width}
      />
      {interior !== 0 && <span className="sa-radar-interior">INTERIOR {interior}</span>}
    </div>
  );
}

/** The black ring is drawn as a black silhouette of the `radardisc` quarter (CHud::DrawRadar tints it black). */
function blackSilhouette(raster: RadarRaster): CanvasImageSource {
  const canvas = rasterCanvas(raster);
  const context = canvas.getContext('2d');
  if (context === null) return canvas;
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);

  return canvas;
}

/**
 * Camera-relative radar (native CRadar rotates so the camera's forward is up). The game camera's
 * forward in native XY is (dir.x, -dir.z); a missing/mock camera keeps the radar north-up. `direction` is
 * the caller's scratch vector (no allocation per read).
 */
function cameraHeadingOf(game: Game, direction: Vector3): number {
  if (typeof game.getCamera !== 'function') return 0;
  game.getCamera().getWorldDirection(direction);
  if (Math.hypot(direction.x, direction.z) < 1e-6) return 0; // looking straight up/down: no heading

  return Math.atan2(-direction.x, -direction.z);
}
