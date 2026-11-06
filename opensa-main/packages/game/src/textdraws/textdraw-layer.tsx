import type {
  TextdrawClick,
  TextdrawEvent,
  TextdrawSelectEvent,
  TrackedTextdrawSelect,
} from '@samp-web/client/samp-session.js';

import { type ReactElement, useEffect, useRef, useState } from 'react';

import type { AsyncImageResolver } from './sprite-resolver';

import { frameCount } from '../diagnostics/frame-stats';
import type { LazyNativeTextRenderer } from './native-text-render';
import { solidOrHiddenSpriteResolver } from './solid-sprites';
import { createCanvasTextMeasurer } from './text-measure';
import { TextdrawStore } from './textdraw-model';
import {
  type ModelPreviewResolver,
  type SpriteResolver,
  TextdrawOverlay,
  type TextdrawSelection,
} from './textdraw-overlay';
import { clickTargetOf, isCancelKey } from './textdraw-select';

/**
 * The multiplayer surface the layer needs (`MpConnection` satisfies it
 * structurally — the HUD's HudScoreboard pattern, keeping this decoupled from
 * the connection class).
 */
export interface TextdrawSource {
  /** ESC out of textdraw selection (RPC 83 — optional: a source without it renders a passive layer). */
  cancelTextdrawSelect?(): void;
  clickTextdraw?(click: TextdrawClick): void;
  /** Script-shown textdraw pushes (RPC 134/135/105 — see SampSession.onTextdraw). */
  onTextdraw(cb: (event: TextdrawEvent) => void): () => void;
  onTextdrawSelect?(cb: (event: TextdrawSelectEvent) => void): () => void;
  /** Connection state — dropping offline disposes every shown textdraw. */
  status(): { connection: 'closed' | 'connecting' | 'online' };
  textdrawSelectOf?(): null | TrackedTextdrawSelect;
}

/**
 * Relay one decoded textdraw RPC event into the store — the wiring contract:
 * RPC 134 PlayerShowTextDraw → `create` (re-sent ids replace), RPC 135
 * PlayerHideTextDraw → `hide`, RPC 105 PlayerTextDrawSetString →
 * `setString(payload, payload.Text)`. The decoded samp-web field names mirror
 * the renderer's types one-to-one, so the payload passes through unmodified
 * (structural compatibility is asserted in textdraw-model.test.ts and
 * textdraw-layer.test.ts).
 */
export function applyTextdrawEvent(store: TextdrawStore, event: TextdrawEvent): void {
  switch (event.type) {
    case 'hide':
      store.hide(event.data);

      return;
    case 'setString':
      store.setString(event.data, event.data.Text);

      return;
    case 'show':
      store.create(event.data);

      return;
  }
}

/** Selection state after one RPC 83 event (begin = active with the hover colour, end = off). */
export function applyTextdrawSelectEvent(event: TextdrawSelectEvent): null | TrackedTextdrawSelect {
  return event.type === 'begin' ? { hoverColour: event.hoverColour } : null;
}

/** Offline-gate poll cadence (a plain class — no state-change events; the HUD's pattern). */
const STATUS_POLL_MS = 250;

/**
 * The wiring half of the textdraw layer: one `TextdrawStore` fed by the
 * connection's textdraw bus, re-rendering the pure {@link TextdrawOverlay}
 * after every relayed RPC (a version bump per event, like the scoreboard's
 * onPlayers pushes). Going offline disposes the store — a disconnect drops
 * every server textdraw, exactly like the vanilla client.
 */
export function TextdrawLayer({
  modelPreviewResolver = null,
  nativeText = null,
  source,
  spriteResolver = solidOrHiddenSpriteResolver,
  viewport,
}: {
  /** Optional style-5 preview renderer seam (root wires it; null → "Model N" placeholders). */
  modelPreviewResolver?: ModelPreviewResolver | null;
  /**
   * Optional native-atlas text renderer (`createLazyNativeTextRenderer`; root
   * wires it): styles 0-3 whose glyphs this install can draw render as cached
   * atlas bitmaps; every null answer keeps the web font. It loads `fonts.txd`
   * on the first textdraw and re-renders when ready (`imagesVersion`).
   */
  nativeText?: LazyNativeTextRenderer | null;
  source: null | TextdrawSource;
  /** Style-4 sprite seam (default: the flat-colour sprites, everything else drawn empty; root wires the TXD-backed one). */
  spriteResolver?: SpriteResolver;
  /** The canvas CSS size (the 640×448 design grid stretches onto it). */
  viewport: { height: number; width: number };
}): null | ReactElement {
  frameCount('textdraw-layer.render');
  const storeRef = useRef<null | TextdrawStore>(null);
  if (storeRef.current === null) {
    storeRef.current = new TextdrawStore();
  }
  const measurerRef = useRef<null | ReturnType<typeof createCanvasTextMeasurer>>(null);
  measurerRef.current ??= createCanvasTextMeasurer();
  const [, setVersion] = useState(0);
  // Bumped only by async resolvers (not by RPCs): the overlay re-renders a textdraw whose view did not change only when it moves.
  const [imagesVersion, setImagesVersion] = useState(0);
  const [select, setSelect] = useState<null | TrackedTextdrawSelect>(null);
  const [hoverKey, setHoverKey] = useState<null | string>(null);

  useEffect(() => {
    if (source === null) {
      return;
    }

    return source.onTextdraw((event) => {
      applyTextdrawEvent(storeRef.current!, event);
      setVersion((version) => version + 1);
    });
  }, [source]);

  // Async resolvers (TXD loads, model renders, the font atlas) finish after the first paint: re-render when they say so.
  useEffect(() => {
    const unsubscribe = [spriteResolver, modelPreviewResolver, nativeText].map((resolver) =>
      (resolver as null | Partial<AsyncImageResolver>)?.subscribe?.(() => setImagesVersion((version) => version + 1)),
    );

    return (): void => {
      for (const off of unsubscribe) {
        off?.();
      }
    };
  }, [modelPreviewResolver, nativeText, spriteResolver]);

  // Selection mode (RPC 83): follow the session's begin/end, and free the cursor
  // while it is active (the pointer-lock look would swallow the mouse).
  useEffect(() => {
    if (source?.onTextdrawSelect === undefined) {
      return;
    }
    setSelect(source.textdrawSelectOf?.() ?? null);

    return source.onTextdrawSelect((event) => {
      setSelect(applyTextdrawSelectEvent(event));
      setHoverKey(null);
    });
  }, [source]);

  const selecting = select !== null;
  useEffect(() => {
    if (!selecting || source === null) {
      return;
    }
    document.exitPointerLock?.();
    // A lock granted while selection is up (a pending gesture-close re-lock request racing a new
    // selection) would swallow the cursor too: selection needs it. Same re-release guard as the
    // dialog/menu paths — releasing fires a change with null, so no loop. The selection itself is
    // NOT a re-lock trigger: clickTextdraw only sends RPC 83, the mode stays active until the
    // server ends it (samp-session.ts), so a click here must never take the lock.
    const onLockChange = (): void => {
      if (document.pointerLockElement) {
        document.exitPointerLock?.();
      }
    };
    document.addEventListener('pointerlockchange', onLockChange);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isCancelKey(event)) {
        event.preventDefault();
        event.stopPropagation(); // the app's Escape pause must not also fire
        source.cancelTextdrawSelect?.();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    return (): void => {
      document.removeEventListener('pointerlockchange', onLockChange);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [selecting, source]);

  // Disconnect teardown: dispose the pools once the connection drops (poll —
  // the connection exposes no state-change event; the HUD money gate's pattern).
  useEffect(() => {
    if (source === null) {
      return;
    }
    let online = source.status().connection === 'online';
    const poll = window.setInterval(() => {
      const now = source.status().connection === 'online';
      if (online && !now) {
        storeRef.current?.dispose();
        setSelect(null);
        setVersion((version) => version + 1);
      }
      online = now;
    }, STATUS_POLL_MS);

    return (): void => window.clearInterval(poll);
  }, [source]);

  if (source === null || viewport.height <= 0 || viewport.width <= 0) {
    return null; // nothing measured yet (or offline-only mount): nothing to draw
  }

  const selection: null | TextdrawSelection =
    select === null
      ? null
      : {
          hoverColour: select.hoverColour,
          hoverKey,
          onClick: (view) => source.clickTextdraw?.(clickTargetOf(view)),
          onHover: setHoverKey,
        };

  return (
    <TextdrawOverlay
      draws={storeRef.current.snapshot()}
      imagesVersion={imagesVersion}
      modelPreviewResolver={modelPreviewResolver}
      nativeTextRenderer={nativeText === null ? null : nativeText.render}
      selection={selection}
      spriteResolver={spriteResolver}
      textMeasurer={measurerRef.current}
      viewport={viewport}
    />
  );
}
