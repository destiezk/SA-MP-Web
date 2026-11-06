import { createModelPreviewResolver, type ModelPreviewResolver } from './model-preview';
import { type AsyncImageResolver, canvasSpriteEncoder, createSpriteResolver } from './sprite-resolver';
import { createFsSpriteTxdLoader, type SpriteFs, type TxdParser } from './sprite-txd-source';
import {
  createThreePreviewRenderer,
  estimateObjectBytes,
  type PreviewGlFactory,
  type ThreePreviewSubject,
} from './three-preview-renderer';

/** Diagnostics object published as `window.__opensaTextdrawImages` (a getter: always current). */
export interface TextdrawImageDiagnostics {
  models: ReturnType<ModelPreviewResolver['stats']>;
  sprites: object;
}

export interface TextdrawImageResolvers {
  dispose(): void;
  modelPreview: ModelPreviewResolver;
  sprite: AsyncImageResolver;
}

/**
 * The two app-level resolvers for `TextdrawLayer`: TXD-backed sprites and
 * offscreen model previews. The host supplies the VFS and a model loader
 * (`loadModel` returns a native Z-up object plus its cleanup, or null for ids
 * it cannot build); everything else (caches, throttling, the single GL
 * context) lives here. Counters are published as
 * `window.__opensaTextdrawImages` (renders, loads, failures, evictions, ms
 * spent, bytes, GPU geometries/textures/programs) for browser runs.
 */
export function createTextdrawImageResolvers(options: {
  fs: SpriteFs;
  glFactory?: PreviewGlFactory;
  loadModel(model: number, colours: { color1: number; color2: number }): Promise<null | ThreePreviewSubject>;
  /** `parseTxd` from `@opensa/renderware` (the game layer cannot import it). */
  parseTxd: TxdParser;
}): TextdrawImageResolvers {
  const sprite = createSpriteResolver({
    encode: canvasSpriteEncoder,
    loadTxd: createFsSpriteTxdLoader(options.fs, options.parseTxd),
  });
  const modelPreview = createModelPreviewResolver<ThreePreviewSubject>({
    createRenderer: () => createThreePreviewRenderer(options.glFactory),
    loadModel: async (model, colours) => {
      const subject = await options.loadModel(model, colours);

      return subject === null ? null : { ...subject, bytes: subject.bytes ?? estimateObjectBytes(subject.object) };
    },
  });
  const host = globalThis as { __opensaTextdrawImages?: TextdrawImageDiagnostics };
  Object.defineProperty(host, '__opensaTextdrawImages', {
    configurable: true,
    get: (): TextdrawImageDiagnostics => ({ models: modelPreview.stats(), sprites: sprite.stats?.() ?? {} }),
  });

  return {
    dispose(): void {
      sprite.dispose();
      modelPreview.dispose();
      delete host.__opensaTextdrawImages;
    },
    modelPreview,
    sprite,
  };
}
