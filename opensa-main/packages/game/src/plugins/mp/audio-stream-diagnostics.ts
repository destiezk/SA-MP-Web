import type { AudioElementLike } from './audio-stream';

/**
 * Observability for SA-MP audio streams (RPC 41). `AudioStreamPlayer` hands the URL to an `<audio>` element and
 * swallows the `play()` rejection, so a stream the browser refuses just stays silent. The two common refusals:
 *
 *  - MIXED CONTENT: the page is served over `https:` and the server sends an `http://` URL (every SA-MP radio/stream
 *    URL is plain http in practice). Browsers either auto-upgrade it to `https://` (Chrome/Firefox/Safari do this for
 *    audio/video and block when the upgraded fetch fails) or block it; the page cannot tell which except through the
 *    element's `error` event (MEDIA_ERR_SRC_NOT_SUPPORTED = 4) / the `play()` rejection (`NotSupportedError`).
 *    Loopback hosts are "potentially trustworthy" and are not mixed content.
 *  - AUTOPLAY: `play()` rejects with `NotAllowedError` before the first user gesture.
 *
 * This module only OBSERVES: it classifies the URL against the page protocol, warns once per URL, and records the
 * element's real outcome (playing / error / autoplay-blocked) so a diagnostics readout can say why nothing is audible.
 * It never rewrites URLs, proxies audio or retries.
 */

export interface StreamDiagnosticsDeps {
  /** The page protocol (`window.location.protocol`), e.g. `https:`. */
  pageProtocol: string;
  /** Warning sink (`console.warn` in the host). */
  warn: (message: string) => void;
}

export interface StreamDiagnosticsSnapshot {
  /** The newest request, or null before any. */
  current: null | StreamStatus;
  /** The last few requests, oldest first. */
  history: readonly StreamStatus[];
  pageProtocol: string;
  /** Warnings emitted so far (each URL warns once). */
  warnings: readonly string[];
}

export type StreamRisk = 'mixed-content' | 'none';

export type StreamState = 'autoplay-blocked' | 'error' | 'playing' | 'rejected' | 'requested' | 'stopped';

/** One stream request and what the browser did with it. */
export interface StreamStatus {
  /** Human-readable cause (mixed-content note, error code, rejection name). */
  detail: string;
  risk: StreamRisk;
  state: StreamState;
  /** The URL (truncated to 120 chars). */
  url: string;
}

/** What the instrumentation needs from a real `HTMLAudioElement` beyond {@link AudioElementLike}. */
type ObservableElement = AudioElementLike & {
  addEventListener?(type: string, listener: () => void): void;
  error?: null | { code: number };
};

const HISTORY_LIMIT = 8;
const URL_LIMIT = 120;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

export class AudioStreamDiagnostics {
  private current: null | StreamStatus = null;
  private readonly deps: StreamDiagnosticsDeps;
  private readonly history: StreamStatus[] = [];
  private readonly urlOf = new WeakMap<object, StreamStatus>();
  private readonly warned = new Set<string>();
  private readonly warnings: string[] = [];

  constructor(deps: StreamDiagnosticsDeps) {
    this.deps = deps;
  }

  /** A relative/templated/empty URL the host refused to hand to the browser (the stream is stopped instead). */
  noteRejected(rawUrl: string): StreamStatus {
    return this.push({
      detail: 'not an absolute http(s) URL; stream stopped',
      risk: 'none',
      state: 'rejected',
      url: rawUrl,
    });
  }

  /** RPC 41 accepted: record the request and warn once per URL when it is mixed content. */
  noteRequest(url: string): StreamStatus {
    const risk = mixedContentRisk(url, this.deps.pageProtocol);
    const status = this.push({
      detail: risk === 'mixed-content' ? 'http URL on an https page (mixed content)' : '',
      risk,
      state: 'requested',
      url,
    });
    if (risk === 'mixed-content') {
      this.warnOnce(
        `mixed:${url}`,
        `[audio-stream] ${status.url} is plain http but the page is ${this.deps.pageProtocol}: the browser will block or ` +
          'upgrade this audio, so the stream will probably stay silent (no proxy is applied).',
      );
    }

    return status;
  }

  /** RPC 42 / replacement: the current stream ended by request. */
  noteStopped(): void {
    if (this.current !== null && this.current.state !== 'error' && this.current.state !== 'rejected') {
      this.current.state = 'stopped';
    }
  }

  /** The newest request + the bounded history, for a diagnostics readout. */
  snapshot(): StreamDiagnosticsSnapshot {
    return {
      current: this.current === null ? null : { ...this.current },
      history: this.history.map((entry) => ({ ...entry })),
      pageProtocol: this.deps.pageProtocol,
      warnings: [...this.warnings],
    };
  }

  /**
   * Wrap an element factory so each element reports its real outcome: `playing`, the `error` event (with the media
   * error code) and a `play()` rejection (`NotAllowedError` = autoplay policy). Events that follow `stop()`
   * (`src = ''`) are ignored. The returned elements are the originals, only instrumented.
   */
  wrap<T extends AudioElementLike>(create: () => T): () => T {
    return () => {
      const element = create();
      this.instrument(element);

      return element;
    };
  }

  private instrument(element: ObservableElement): void {
    const play = element.play.bind(element);
    element.play = (): Promise<void> | void => {
      const status = this.current;
      if (status !== null) {
        this.urlOf.set(element, status);
      }
      const result = play();
      if (result !== undefined) {
        result.catch((error: unknown) => this.onPlayRejected(element, error));
      }

      return result;
    };
    element.addEventListener?.('playing', () => this.transition(element, 'playing', ''));
    element.addEventListener?.('error', () => {
      if (!element.src) {
        return; // `stop()` clears src, which browsers report as an error — not a failure
      }
      const code = element.error?.code;
      const base = code === undefined ? 'media error' : `media error ${code}`;
      const hint = code === MEDIA_ERR_SRC_NOT_SUPPORTED ? ' (source not supported / blocked)' : '';
      this.transition(element, 'error', this.mixedNote(element) + base + hint);
    });
  }

  private mixedNote(element: object): string {
    return this.urlOf.get(element)?.risk === 'mixed-content' ? 'mixed content likely: ' : '';
  }

  private onPlayRejected(element: ObservableElement, error: unknown): void {
    if (!element.src) {
      return; // stopped before the browser answered
    }
    const name = error instanceof Error ? error.name : 'Error';
    if (name === 'NotAllowedError') {
      this.transition(element, 'autoplay-blocked', 'play() blocked by the autoplay policy (needs a user gesture)');

      return;
    }
    this.transition(element, 'error', `${this.mixedNote(element)}play() rejected: ${name}`);
  }

  private push(status: StreamStatus): StreamStatus {
    const entry: StreamStatus = { ...status, url: status.url.slice(0, URL_LIMIT) };
    this.current = entry;
    this.history.push(entry);
    if (this.history.length > HISTORY_LIMIT) {
      this.history.shift();
    }

    return entry;
  }

  private transition(element: object, state: StreamState, detail: string): void {
    const status = this.urlOf.get(element);
    if (status === undefined || status.state === 'stopped') {
      return;
    }
    status.state = state;
    if (detail !== '') {
      status.detail = detail;
    }
    if (state === 'error' || state === 'autoplay-blocked') {
      this.warnOnce(`${state}:${status.url}`, `[audio-stream] ${status.url}: ${status.detail}`);
    }
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) {
      return;
    }
    this.warned.add(key);
    this.warnings.push(message);
    if (this.warnings.length > HISTORY_LIMIT) {
      this.warnings.shift();
    }
    this.deps.warn(message);
  }
}

/** Whether `url` would be mixed content on a page served with `pageProtocol`. Unparseable URLs are "none". */
export function mixedContentRisk(url: string, pageProtocol: string): StreamRisk {
  if (pageProtocol !== 'https:') {
    return 'none';
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'none';
  }
  if (parsed.protocol !== 'http:') {
    return 'none';
  }
  const host = parsed.hostname.toLowerCase();

  return LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') ? 'none' : 'mixed-content';
}
