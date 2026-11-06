import type { AnimationClip } from 'three';

import { type AnimationLibraryTier, classifyAnimationLibrary } from './animation-library-policy';

/**
 * Lazy, policy-gated store of non-PED animation libraries (`<lib>.ifp`).
 *
 * `blocked`     the policy refuses the name (invalid, PED, denied or not allowlisted): never loaded.
 * `unavailable` allowlisted but `<lib>.ifp` is not a manifest key: never loaded, never thrown.
 * `idle`        loadable, not requested yet.
 * `loading` / `ready` / `failed`  load state; `failed` allows a new `request` (the caller bounds retries).
 *
 * Clips are keyed `"<lib>:<name>"` (both lower-case) in a map of their own, so identical names in
 * several libraries stay separate and the PED clip map is never touched. Mirrors
 * `demandAnimationBank` in canvas-host.tsx: one load per library, shared in-flight promise, a
 * failure is forgotten and rethrown so a later request retries.
 */
export type AnimationLibraryStatus = 'blocked' | 'failed' | 'idle' | 'loading' | 'ready' | 'unavailable';

export interface AnimationLibraryStore {
  /** Source clips of every loaded library, `"<lib>:<name>"` -> clip. Grows as libraries load. */
  readonly clips: ReadonlyMap<string, AnimationClip>;
  keyOf: (lib: string, name: string) => string;
  /**
   * Resolves once the library is ready, or immediately when it is blocked or unavailable (inspect
   * `statusOf`). Rejects with the loader's error when the load fails, like `demandAnimationBank`;
   * callers that do not await it must catch.
   */
  request: (lib: string) => Promise<void>;
  statusOf: (lib: string) => AnimationLibraryStatus;
}

export interface AnimationLibraryStoreDeps {
  /** Opt-in policy tiers to honour; default none (starter list only). */
  readonly enabledTiers?: readonly AnimationLibraryTier[];
  /** Manifest membership of an asset name such as `dancing.ifp`. */
  readonly hasLibrary: (ifpName: string) => boolean;
  /** Loads and parses one IFP into clips keyed by lower-case animation name. */
  readonly loadAnimations: (ifpName: string) => Promise<ReadonlyMap<string, AnimationClip>>;
}

type LoadState = { readonly load: Promise<void>; readonly status: 'loading' } | { readonly status: 'failed' | 'ready' };

export function createAnimationLibraryStore(deps: AnimationLibraryStoreDeps): AnimationLibraryStore {
  const enabledTiers = deps.enabledTiers ?? [];
  const clips = new Map<string, AnimationClip>();
  /** Only allowlisted stems ever get an entry, so wire strings cannot grow this map. */
  const states = new Map<string, LoadState>();

  const keyOf = (lib: string, name: string): string => `${lib}:${name}`.toLowerCase();

  /** The stem to load, or null when the policy refuses `lib`. */
  const allowedStem = (lib: string): null | string => {
    const verdict = classifyAnimationLibrary(lib, enabledTiers);

    return verdict.kind === 'allowed' ? verdict.stem : null;
  };

  const statusOf = (lib: string): AnimationLibraryStatus => {
    const stem = allowedStem(lib);
    if (stem === null) {
      return 'blocked';
    }

    const state = states.get(stem);
    if (state) {
      return state.status;
    }

    return deps.hasLibrary(`${stem}.ifp`) ? 'idle' : 'unavailable';
  };

  /** Calls the loader now; a synchronous throw becomes a rejection like any other load failure. */
  const invokeLoader = (stem: string): Promise<ReadonlyMap<string, AnimationClip>> => {
    try {
      return deps.loadAnimations(`${stem}.ifp`);
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const startLoad = (stem: string): Promise<void> => {
    const load = invokeLoader(stem).then(
      (loaded) => {
        // A loader that resolves a non-Map would throw here, outside the rejection handler below.
        const staged = new Map<string, AnimationClip>();
        try {
          for (const [name, clip] of loaded) {
            staged.set(keyOf(stem, name), clip);
          }
        } catch (error: unknown) {
          states.set(stem, { status: 'failed' });
          throw error;
        }
        for (const [key, clip] of staged) {
          clips.set(key, clip);
        }
        states.set(stem, { status: 'ready' });
      },
      (error: unknown) => {
        states.set(stem, { status: 'failed' });
        throw error;
      },
    );
    states.set(stem, { load, status: 'loading' });

    return load;
  };

  const request = (lib: string): Promise<void> => {
    const stem = allowedStem(lib);
    if (stem === null) {
      return Promise.resolve();
    }

    const state = states.get(stem);
    if (state?.status === 'loading') {
      return state.load;
    }

    if (state?.status === 'ready') {
      return Promise.resolve();
    }

    if (!deps.hasLibrary(`${stem}.ifp`)) {
      return Promise.resolve();
    }

    return startLoad(stem);
  };

  return { clips, keyOf, request, statusOf };
}
