import { BoundedCache } from './bounded-cache';
import { type AsyncImageResolver, cssUrlOf, HIDDEN_IMAGE } from './sprite-resolver';

export interface ModelPreviewOptions<S extends PreviewSubject> {
  /** Per-frame work budget in ms (default 4): after the first render of a frame no more start once it is spent. */
  budgetMs?: number;
  clearTimer?: (handle: unknown) => void;
  clock?: () => number;
  /** Lazy, called at most once (the single shared GL context). A throw disables previews (placeholders). */
  createRenderer(): PreviewRenderer<S>;
  /** Cancellable "next frame" (default: requestAnimationFrame, else a 16 ms timeout). */
  frame?: (callback: () => void) => () => void;
  /** Build the drawable for a model id (ped skin / vehicle / ...); null = no such model (permanent placeholder). */
  loadModel(model: number, colours: { color1: number; color2: number }): Promise<null | S>;
  maxCachedChars?: number;
  maxCachedImages?: number;
  maxConcurrentLoads?: number;
  /** Model loads STARTED per frame (default 1: staggered, a load is main-thread parse work). */
  maxLoadsPerFrame?: number;
  /** Never-seen model keys admitted per second (DoS bound against a server cycling ids). Default 64. */
  maxNewModelsPerSecond?: number;
  maxQueued?: number;
  /** Renders per frame (default 2). */
  maxRendersPerFrame?: number;
  /** Failed attempts (load error / empty render) before the placeholder becomes permanent (default 3). */
  maxRetries?: number;
  /** Loaded-model pool caps: count (default 4) and estimated bytes (default 48 MiB). */
  maxSubjectBytes?: number;
  maxSubjects?: number;
  now?: () => number;
  /** Base retry delay in ms, multiplied by the attempt number (default 15 000). */
  retryAfterMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  /** A queued request not re-asked for this long is dropped: the tile is hidden/off-screen (default 1500 ms). */
  staleMs?: number;
}

/** What a style-5 textdraw asks for (the wire fields; letter/background colours are not part of the image). */
export interface ModelPreviewParams {
  color1: number;
  color2: number;
  model: number;
  rotation: { x: number; y: number; z: number };
  zoom: number;
}

export interface ModelPreviewResolver extends AsyncImageResolver {
  stats(): ModelPreviewStats;
}

/** Counters for `window.__opensaTextdrawImages` (cumulative since start unless noted). */
export interface ModelPreviewStats {
  blank: number;
  /** Queued requests dropped because their tile stopped asking (hidden / off-screen). */
  dropped: number;
  /** Cached images + loaded models evicted. */
  evictions: number;
  failures: number;
  gpu: Record<string, number>;
  imageChars: number;
  images: number;
  loads: number;
  /** Attempts skipped because the GL context was lost / times it was restored. */
  lostSkips: number;
  maxFrameMs: number;
  msSpent: number;
  queued: number;
  renders: number;
  restores: number;
  retries: number;
  subjectBytes: number;
  subjects: number;
  /** Models that do not exist (placeholder, no retry). */
  unsupported: number;
}

/** Draws one subject to an image (`data:image/...` URL); null when it cannot / drew nothing. One shared instance, never per tile. */
export interface PreviewRenderer<S extends PreviewSubject> {
  dispose(): void;
  /** True while the GL context is lost: work pauses and no attempt is counted as a failure. */
  isLost?(): boolean;
  render(subject: S, params: ModelPreviewParams): null | string;
  /** Optional GPU counters for diagnostics (geometries, textures, programs, ...). */
  stats?(): Record<string, number>;
  /** Subscribe to context loss (true) / restore (false); returns the unsubscribe. */
  watchContext?(listener: (lost: boolean) => void): () => void;
}

/** A loaded model the renderer can draw; `dispose` frees what the loader allocated for it. */
export interface PreviewSubject {
  /** Estimated CPU+GPU bytes held (geometry + textures); drives the byte cap of the loaded-model pool. */
  bytes?: number;
  dispose(): void;
}

interface Failure {
  count: number;
  permanent: boolean;
  retryAt: number;
}

interface Job {
  /** The loaded subject this job holds a reference on (null until loaded). */
  entry: null | SubjectEntry;
  key: string;
  params: ModelPreviewParams;
  /** Last time a render pass asked for this image. */
  seen: number;
  state: 'idle' | 'loading';
  subjectKey: string;
}

interface SubjectEntry {
  bytes: number;
  destroyed: boolean;
  evicted: boolean;
  refs: number;
  subject: PreviewSubject;
}

const MAX_MODEL_ID = 0xffff;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 20;
const MAX_ROTATION = 100_000;
const MIB = 1024 * 1024;

/**
 * Neutral "no preview" glyph (a faint head-and-shoulders silhouette) shown for
 * models that do not exist or whose render failed — never a permanently blank
 * tile. A static SVG data URL; the tile backdrop (BackgroundColour) stays
 * visible around it.
 */
export const PREVIEW_PLACEHOLDER_IMAGE = (() => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><g fill="#fff" fill-opacity="0.22">' +
    '<circle cx="32" cy="22" r="9"/><path d="M14 54c0-11 8-19 18-19s18 8 18 19z"/></g></svg>';
  const encoded = typeof btoa === 'function' ? btoa(svg) : Buffer.from(svg).toString('base64');

  return `url("data:image/svg+xml;base64,${encoded}")`;
})();

/**
 * Canonical cache key and clamped params for a preview request; null when the
 * request is not renderable (non-integer / negative / huge model id, non-finite
 * rotation or zoom). Rotation and zoom are rounded to 0.01 so float noise on
 * the wire cannot multiply entries.
 */
export function previewParamsOf(draw: {
  Color1: number;
  Color2: number;
  Model: number;
  Rotation: { x: number; y: number; z: number };
  Zoom: number;
}): null | { key: string; params: ModelPreviewParams } {
  const { Model, Rotation, Zoom } = draw;
  const numbers = [Rotation.x, Rotation.y, Rotation.z, Zoom];
  if (!Number.isInteger(Model) || Model < 0 || Model > MAX_MODEL_ID || !numbers.every(Number.isFinite)) {
    return null;
  }
  if ([Rotation.x, Rotation.y, Rotation.z].some((angle) => Math.abs(angle) > MAX_ROTATION)) {
    return null;
  }
  const round = (value: number): number => Math.round(value * 100) / 100;
  const params: ModelPreviewParams = {
    color1: Number.isInteger(draw.Color1) ? draw.Color1 : -1,
    color2: Number.isInteger(draw.Color2) ? draw.Color2 : -1,
    model: Model,
    rotation: { x: round(Rotation.x), y: round(Rotation.y), z: round(Rotation.z) },
    zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, round(Zoom))),
  };
  const { rotation } = params;

  return {
    key: `${params.model}|${rotation.x}|${rotation.y}|${rotation.z}|${params.zoom}|${params.color1}|${params.color2}`,
    params,
  };
}

function defaultFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(callback);

    return (): void => cancelAnimationFrame(id);
  }
  const id = setTimeout(callback, 16);

  return (): void => clearTimeout(id);
}

const defaultClock = (): number => (typeof performance === 'undefined' ? Date.now() : performance.now());

/**
 * Style-5 resolver: renders previews on demand with one shared renderer.
 * `resolve(view)` is synchronous and side-effect-light (it only records demand;
 * loads and renders run from animation frames, never inside a React render):
 * a cached image, {@link HIDDEN_IMAGE} while the first request is queued, or
 * {@link PREVIEW_PLACEHOLDER_IMAGE} for a missing model / a failed attempt.
 *
 * Work per frame is time-boxed (`budgetMs`, always at least one render),
 * model loads are staggered (`maxLoadsPerFrame`), a request nobody re-asked
 * for within `staleMs` (hidden tile) is dropped, and memory is bounded: image
 * cache by count and chars, loaded models by count and estimated bytes
 * (disposed on eviction once no job holds them). Failures are never final
 * blanks: a load error or empty render shows the placeholder and retries up to
 * `maxRetries` times with growing delay (a timer notifies subscribers so the
 * layer re-asks); a model the loader says does not exist is a permanent
 * placeholder. `stats()` feeds `window.__opensaTextdrawImages`.
 */
export function createModelPreviewResolver<S extends PreviewSubject>(
  options: ModelPreviewOptions<S>,
): ModelPreviewResolver {
  const frame = options.frame ?? defaultFrame;
  const now = options.now ?? Date.now;
  const clock = options.clock ?? defaultClock;
  const setTimer = options.setTimer ?? ((callback, ms): unknown => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((handle): void => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const retryAfterMs = options.retryAfterMs ?? 15_000;
  const maxRetries = Math.max(1, options.maxRetries ?? 3);
  const budgetMs = options.budgetMs ?? 4;
  const staleMs = options.staleMs ?? 1500;
  const maxConcurrent = Math.max(1, options.maxConcurrentLoads ?? 2);
  const maxLoadsPerFrame = Math.max(1, options.maxLoadsPerFrame ?? 1);
  const maxQueued = Math.max(1, options.maxQueued ?? 64);
  const maxNewModelsPerSecond = Math.max(1, options.maxNewModelsPerSecond ?? 64);
  const perFrame = Math.max(1, options.maxRendersPerFrame ?? 2);
  const maxSubjects = Math.max(1, options.maxSubjects ?? 4);
  const maxSubjectBytes = options.maxSubjectBytes ?? 48 * MIB;
  const counters = {
    blank: 0,
    dropped: 0,
    evictions: 0,
    failures: 0,
    loads: 0,
    lostSkips: 0,
    maxFrameMs: 0,
    msSpent: 0,
    renders: 0,
    restores: 0,
    retries: 0,
    unsupported: 0,
  };
  const images = new BoundedCache<string>({
    maxEntries: options.maxCachedImages ?? 96,
    maxWeight: options.maxCachedChars ?? 16 * MIB,
    onEvict: () => {
      counters.evictions += 1;
    },
  });
  // Far above the number of textdraws a server can show (2048 + 256), so a screenful of missing models can never evict
  // each other and be re-asked forever (render <-> load churn); ready models live in a different pool.
  const modelFailures = new BoundedCache<Failure>({ maxEntries: 4096, maxWeight: 4096 });
  const renderFailures = new BoundedCache<Failure>({ maxEntries: 4096, maxWeight: 4096 });
  /** Model keys already asked for (bounded): only NEVER-seen ones count against the admission rate. */
  const knownModels = new BoundedCache<true>({ maxEntries: 4096, maxWeight: 4096 });
  let windowStart = 0;
  let windowCount = 0;
  let contextLost = false;
  let unwatchContext: (() => void) | null = null;
  const subjects = new Map<string, SubjectEntry>();
  /** Every entry not yet destroyed (cached or still referenced by a job). */
  const live = new Set<SubjectEntry>();
  const jobs = new Map<string, Job>();
  const listeners = new Set<() => void>();
  let renderer: null | PreviewRenderer<S> = null;
  let rendererFailed = false;
  let cancelFrame: (() => void) | null = null;
  let retryTimer: null | { at: number; handle: unknown } = null;
  let loading = 0;
  /** Model keys with a load in flight: other rotations of the same model wait for it instead of loading again. */
  const loadingKeys = new Set<string>();
  let disposed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const destroy = (entry: SubjectEntry): void => {
    if (!entry.destroyed) {
      entry.destroyed = true;
      live.delete(entry);
      entry.subject.dispose();
    }
  };

  const release = (entry: SubjectEntry): void => {
    entry.refs -= 1;
    if (entry.evicted && entry.refs <= 0) {
      destroy(entry);
    }
  };

  const poolBytes = (): number => {
    let total = 0;
    for (const entry of subjects.values()) {
      total += entry.bytes;
    }

    return total;
  };

  const evictSubjects = (): void => {
    for (const [key, entry] of subjects) {
      if (subjects.size <= maxSubjects && poolBytes() <= maxSubjectBytes) {
        return;
      }
      subjects.delete(key);
      entry.evicted = true;
      counters.evictions += 1;
      if (entry.refs <= 0) {
        destroy(entry);
      }
    }
  };

  /** Previews cannot work (no renderer): free every held model and drop the queue. */
  const shutdown = (): void => {
    jobs.clear();
    for (const entry of live) {
      destroy(entry);
    }
    live.clear();
    subjects.clear();
  };

  const hasWork = (): boolean => {
    for (const job of jobs.values()) {
      if (
        job.state === 'idle' &&
        (job.entry !== null ||
          subjects.has(job.subjectKey) ||
          (loading < maxConcurrent && !loadingKeys.has(job.subjectKey)))
      ) {
        return true;
      }
    }

    return false;
  };

  const schedule = (): void => {
    if (cancelFrame !== null || disposed || contextLost || !hasWork()) {
      return;
    }
    cancelFrame = frame(tick);
  };

  const armRetry = (at: number): void => {
    if (disposed || (retryTimer !== null && retryTimer.at <= at)) {
      return;
    }
    if (retryTimer !== null) {
      clearTimer(retryTimer.handle);
    }
    const handle = setTimer(
      () => {
        retryTimer = null;
        if (!disposed) {
          notify(); // the layer re-renders and re-asks; due failures are then retried
        }
      },
      Math.max(0, at - now()) + 1,
    );
    retryTimer = { at, handle };
  };

  /** Pause on WebGL context loss (no failure counted); on restore forget transient failures and resume. */
  const watchContext = (created: PreviewRenderer<S>): void => {
    unwatchContext =
      created.watchContext?.((lost) => {
        if (disposed) {
          return;
        }
        contextLost = lost;
        if (!lost) {
          renderFailures.clear();
          modelFailures.deleteWhere((failure) => !failure.permanent);
          counters.restores += 1;
          notify();
          schedule();
        }
      }) ?? null;
  };

  const recordFailure = (cache: BoundedCache<Failure>, key: string, permanent: boolean): void => {
    const previous = cache.get(key);
    const count = (previous?.count ?? 0) + 1;
    const final = permanent || count >= maxRetries;
    const retryAt = now() + retryAfterMs * count;
    cache.set(key, { count, permanent: final, retryAt }, 1);
    counters.failures += 1;
    if (!final) {
      armRetry(retryAt);
    }
  };

  const failureOf = (job: { key: string; subjectKey: string }): Failure | undefined =>
    modelFailures.get(job.subjectKey) ?? renderFailures.get(job.key);

  const admitNewModel = (subjectKey: string): boolean => {
    if (knownModels.has(subjectKey)) {
      return true;
    }
    const at = now();
    if (at - windowStart >= 1000 || at < windowStart) {
      windowStart = at;
      windowCount = 0;
    }
    if (windowCount >= maxNewModelsPerSecond) {
      return false;
    }
    windowCount += 1;
    knownModels.set(subjectKey, true, 1);

    return true;
  };

  const startLoad = (job: Job): void => {
    job.state = 'loading';
    loading += 1;
    counters.loads += 1;
    loadingKeys.add(job.subjectKey);
    let started: Promise<null | S>;
    try {
      started = options.loadModel(job.params.model, { color1: job.params.color1, color2: job.params.color2 });
    } catch {
      started = Promise.reject(new Error('loadModel threw'));
    }
    void started.then(
      (subject) => finishLoad(job, subject, false),
      () => finishLoad(job, null, true),
    );
  };

  const failModel = (job: Job, permanent: boolean): void => {
    recordFailure(modelFailures, job.subjectKey, permanent);
    if (permanent) {
      counters.unsupported += 1;
    }
    // Same model, other rotations would fail identically: drop them too.
    for (const other of [...jobs.values()]) {
      if (other.subjectKey === job.subjectKey && other.state === 'idle' && other.entry === null) {
        jobs.delete(other.key);
      }
    }
    jobs.delete(job.key);
  };

  const finishLoad = (job: Job, subject: null | S, errored: boolean): void => {
    loading -= 1;
    loadingKeys.delete(job.subjectKey);
    if (disposed || rendererFailed) {
      subject?.dispose();

      return;
    }
    job.state = 'idle';
    if (subject === null) {
      failModel(job, !errored); // null = no such model; a throw may be transient
      notify();
      schedule();

      return;
    }
    const existing = subjects.get(job.subjectKey);
    if (existing !== undefined) {
      subject.dispose(); // a duplicate load raced in
      if (jobs.get(job.key) === job) {
        existing.refs += 1;
        job.entry = existing;
      }
    } else {
      const entry: SubjectEntry = {
        bytes: Math.max(0, subject.bytes ?? 0),
        destroyed: false,
        evicted: false,
        refs: 0,
        subject,
      };
      live.add(entry);
      subjects.set(job.subjectKey, entry);
      if (jobs.get(job.key) === job) {
        entry.refs = 1;
        job.entry = entry;
      }
      evictSubjects();
    }
    schedule();
  };

  const dropStale = (at: number): void => {
    for (const job of [...jobs.values()]) {
      if (job.state === 'idle' && at - job.seen > staleMs) {
        jobs.delete(job.key);
        counters.dropped += 1;
        if (job.entry !== null) {
          release(job.entry);
          job.entry = null;
        }
      }
    }
  };

  const renderJob = (job: Job): void => {
    const entry = job.entry as SubjectEntry;
    jobs.delete(job.key);
    job.entry = null;
    let encoded: null | string = null;
    let threw = false;
    let unrenderable = false;
    try {
      if (renderer === null && !rendererFailed) {
        renderer = options.createRenderer();
        watchContext(renderer);
      }
      encoded = renderer === null ? null : renderer.render(entry.subject as S, job.params);
    } catch (error) {
      threw = true;
      unrenderable = (error as null | { unrenderable?: boolean })?.unrenderable === true;
      if (renderer === null) {
        rendererFailed = true;
      }
    }
    counters.renders += 1;
    release(entry);
    if (rendererFailed) {
      shutdown();

      return;
    }
    const css = encoded === null ? null : cssUrlOf(encoded);
    if (css === null) {
      if (contextLost || renderer?.isLost?.() === true) {
        counters.lostSkips += 1;
        contextLost = true; // paused until the restore event; this attempt is NOT a failure

        return;
      }
      if (unrenderable) {
        recordFailure(modelFailures, job.subjectKey, true); // empty / NaN bounds: retrying cannot help
        counters.unsupported += 1;

        return;
      }
      if (!threw) {
        counters.blank += 1;
      }
      recordFailure(renderFailures, job.key, false);

      return;
    }
    if (renderFailures.has(job.key) || modelFailures.has(job.subjectKey)) {
      counters.retries += 1;
    }
    renderFailures.delete(job.key);
    modelFailures.delete(job.subjectKey);
    images.set(job.key, css, css.length);
  };

  function tick(): void {
    cancelFrame = null;
    if (disposed || contextLost) {
      return; // paused while the GL context is lost; the restore event reschedules
    }
    const t0 = clock();
    dropStale(now());
    let rendered = 0;
    let started = 0;
    for (const job of [...jobs.values()]) {
      if (job.state === 'loading' || !jobs.has(job.key)) {
        continue;
      }
      if (rendered > 0 && clock() - t0 >= budgetMs) {
        break; // time-box: the first render of a frame is always allowed, then the budget rules
      }
      if (job.entry === null) {
        const cached = subjects.get(job.subjectKey);
        if (cached !== undefined) {
          subjects.delete(job.subjectKey);
          subjects.set(job.subjectKey, cached); // most recently used
          cached.refs += 1;
          job.entry = cached;
        } else if (
          started < maxLoadsPerFrame &&
          loading < maxConcurrent &&
          !loadingKeys.has(job.subjectKey) &&
          clock() - t0 < budgetMs
        ) {
          started += 1;
          startLoad(job);
          continue;
        } else {
          continue;
        }
      }
      if (rendered >= perFrame) {
        continue;
      }
      rendered += 1;
      renderJob(job);
    }
    const spent = clock() - t0;
    counters.msSpent += spent;
    counters.maxFrameMs = Math.max(counters.maxFrameMs, spent);
    if (rendered > 0) {
      notify();
    }
    schedule();
  }

  const resolver = ((view): string => {
    if (disposed) {
      return HIDDEN_IMAGE;
    }
    if (rendererFailed) {
      return PREVIEW_PLACEHOLDER_IMAGE;
    }
    const request = previewParamsOf(view.draw);
    if (request === null) {
      return HIDDEN_IMAGE;
    }
    const hit = images.get(request.key);
    if (hit !== undefined) {
      return hit;
    }
    const subjectKey = `${request.params.model}|${request.params.color1}|${request.params.color2}`;
    const queued = jobs.get(request.key);
    if (queued !== undefined) {
      queued.seen = now();

      return failureOf(queued) === undefined ? HIDDEN_IMAGE : PREVIEW_PLACEHOLDER_IMAGE;
    }
    const failure = failureOf({ key: request.key, subjectKey });
    if (failure !== undefined && (failure.permanent || now() < failure.retryAt)) {
      return PREVIEW_PLACEHOLDER_IMAGE;
    }
    if (failure === undefined && !admitNewModel(subjectKey)) {
      return HIDDEN_IMAGE; // flood of never-seen ids: untracked, asked again later
    }
    if (jobs.size >= maxQueued) {
      const oldest = [...jobs.values()].find((job) => job.state === 'idle' && job.entry === null);
      if (oldest === undefined) {
        return failure === undefined ? HIDDEN_IMAGE : PREVIEW_PLACEHOLDER_IMAGE;
      }
      jobs.delete(oldest.key); // newest request wins (e.g. a spinning preview)
    }
    jobs.set(request.key, {
      entry: null,
      key: request.key,
      params: request.params,
      seen: now(),
      state: 'idle',
      subjectKey,
    });
    schedule();

    return failure === undefined ? HIDDEN_IMAGE : PREVIEW_PLACEHOLDER_IMAGE;
  }) as ModelPreviewResolver;

  resolver.subscribe = (listener) => {
    listeners.add(listener);

    return (): void => {
      listeners.delete(listener);
    };
  };
  resolver.stats = (): ModelPreviewStats => ({
    ...counters,
    gpu: renderer?.stats?.() ?? {},
    imageChars: images.weight,
    images: images.size,
    queued: jobs.size,
    subjectBytes: poolBytes(),
    subjects: subjects.size,
  });
  resolver.dispose = (): void => {
    disposed = true;
    cancelFrame?.();
    cancelFrame = null;
    if (retryTimer !== null) {
      clearTimer(retryTimer.handle);
      retryTimer = null;
    }
    listeners.clear();
    shutdown();
    images.clear();
    modelFailures.clear();
    renderFailures.clear();
    unwatchContext?.();
    unwatchContext = null;
    renderer?.dispose();
    renderer = null;
  };

  return resolver;
}
