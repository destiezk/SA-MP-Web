import type { PlayAudioStreamForPlayer } from '@samp-web/netcode/index.js';

import { describe, expect, it } from 'vitest';

import { AudioStreamPlayer } from './audio-stream';
import { AudioStreamDiagnostics, mixedContentRisk } from './audio-stream-diagnostics';

/** A fake `<audio>` element that can fire events and reject play(), like a browser refusing a source. */
class FakeAudio {
  error: null | { code: number } = null;
  loop = false;
  paused = false;
  playError: Error | null = null;
  src = '';
  volume = 1;
  private readonly listeners = new Map<string, (() => void)[]>();

  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }

  pause(): void {
    this.paused = true;
  }

  play(): Promise<void> {
    return this.playError === null ? Promise.resolve() : Promise.reject(this.playError);
  }
}

function setup(pageProtocol: string): {
  created: FakeAudio[];
  diagnostics: AudioStreamDiagnostics;
  player: AudioStreamPlayer;
  warnings: string[];
} {
  const warnings: string[] = [];
  const created: FakeAudio[] = [];
  const diagnostics = new AudioStreamDiagnostics({
    pageProtocol,
    warn: (message): void => {
      warnings.push(message);
    },
  });
  const player = new AudioStreamPlayer({
    createElement: diagnostics.wrap(() => {
      const element = new FakeAudio();
      created.push(element);

      return element;
    }),
  });

  return { created, diagnostics, player, warnings };
}

const request = (URL: string): PlayAudioStreamForPlayer => ({
  Distance: 50,
  Position: { x: 0, y: 0, z: 0 },
  URL,
  Usepos: false,
});

/** An element whose play() rejects with a DOMException-like error of the given name. */
function rejecting(name: string): FakeAudio {
  const element = new FakeAudio();
  element.playError = Object.assign(new Error(name), { name });

  return element;
}

/** The host sequence: record the request, then hand it to the player. */
function start(harness: ReturnType<typeof setup>, url: string): void {
  harness.diagnostics.noteRequest(url);
  harness.player.play(request(url));
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('mixedContentRisk', () => {
  describe('negative cases', () => {
    it('is none on an http page, for https URLs, and for unparseable input', () => {
      expect(mixedContentRisk('http://radio.example:8000/live', 'http:')).toBe('none');
      expect(mixedContentRisk('https://radio.example/live', 'https:')).toBe('none');
      expect(mixedContentRisk('%s', 'https:')).toBe('none');
      expect(mixedContentRisk('', 'https:')).toBe('none');
      expect(mixedContentRisk('ftp://radio.example/x', 'https:')).toBe('none');
    });

    it('treats loopback http as trustworthy (not mixed content)', () => {
      for (const host of ['localhost', '127.0.0.1', '[::1]', 'dev.localhost']) {
        expect(mixedContentRisk(`http://${host}:8000/s`, 'https:')).toBe('none');
      }
    });
  });

  describe('positive cases', () => {
    it('flags an http URL on an https page', () => {
      expect(mixedContentRisk('http://radio.example:8000/live', 'https:')).toBe('mixed-content');
      expect(mixedContentRisk('HTTP://91.134.166.76:8000/stream.mp3', 'https:')).toBe('mixed-content');
    });
  });
});

describe('AudioStreamDiagnostics', () => {
  describe('negative cases', () => {
    it('does not warn for https streams or for http streams on an http page', () => {
      for (const [page, url] of [
        ['https:', 'https://radio.example/live'],
        ['http:', 'http://radio.example/live'],
      ] as const) {
        const harness = setup(page);
        start(harness, url);
        expect(harness.warnings).toStrictEqual([]);
        expect(harness.diagnostics.snapshot().current).toMatchObject({ risk: 'none', state: 'requested' });
      }
    });

    it('warns only once per mixed-content URL, however often the server repeats it', () => {
      const harness = setup('https:');
      for (let i = 0; i < 4; i += 1) start(harness, 'http://radio.example:8000/live');
      expect(harness.warnings).toHaveLength(1);
      start(harness, 'http://other.example/live');
      expect(harness.warnings).toHaveLength(2);
    });

    it('ignores the error event that stop() causes by clearing src', () => {
      const harness = setup('https:');
      start(harness, 'http://radio.example/live');
      const element = harness.created[0];
      harness.player.stop();
      harness.diagnostics.noteStopped();
      element.error = { code: 4 };
      element.emit('error');
      expect(harness.diagnostics.snapshot().current).toMatchObject({ state: 'stopped' });
      expect(harness.warnings).toHaveLength(1); // only the mixed-content warning
    });

    it('does not report a play() rejection that arrives after the stream was stopped', async () => {
      const diagnostics = new AudioStreamDiagnostics({ pageProtocol: 'http:', warn: (): void => undefined });
      diagnostics.noteRequest('http://radio.example/live');
      const element = diagnostics.wrap(() => rejecting('NotAllowedError'))();
      element.src = ''; // stop() already cleared it
      void element.play();
      await flush();
      expect(diagnostics.snapshot().current).toMatchObject({ state: 'requested' });
    });

    it('keeps the history bounded', () => {
      const harness = setup('https:');
      for (let i = 0; i < 20; i += 1) harness.diagnostics.noteRequest(`https://radio.example/${i}`);
      expect(harness.diagnostics.snapshot().history).toHaveLength(8);
      expect(harness.diagnostics.snapshot().history[0].url).toBe('https://radio.example/12');
    });
  });

  describe('positive cases', () => {
    it('warns once with the URL, the page protocol and the no-proxy note for mixed content', () => {
      const harness = setup('https:');
      start(harness, 'http://radio.example:8000/live');
      expect(harness.warnings).toHaveLength(1);
      expect(harness.warnings[0]).toContain('http://radio.example:8000/live');
      expect(harness.warnings[0]).toContain('https:');
      expect(harness.warnings[0]).toContain('no proxy');
      expect(harness.diagnostics.snapshot().current).toMatchObject({
        detail: 'http URL on an https page (mixed content)',
        risk: 'mixed-content',
      });
    });

    it('records the real outcome when the browser blocks the source (error event, code 4)', () => {
      const harness = setup('https:');
      start(harness, 'http://radio.example/live');
      const element = harness.created[0];
      element.error = { code: 4 };
      element.emit('error');
      const status = harness.diagnostics.snapshot().current!;
      expect(status.state).toBe('error');
      expect(status.detail).toBe('mixed content likely: media error 4 (source not supported / blocked)');
      expect(harness.warnings).toHaveLength(2);
      element.emit('error'); // a repeat does not warn again
      expect(harness.warnings).toHaveLength(2);
    });

    it('records a play() rejection as autoplay-blocked for NotAllowedError', async () => {
      const warnings: string[] = [];
      const diagnostics = new AudioStreamDiagnostics({
        pageProtocol: 'https:',
        warn: (m): void => {
          warnings.push(m);
        },
      });
      diagnostics.noteRequest('https://radio.example/live');
      const element = diagnostics.wrap(() => rejecting('NotAllowedError'))();
      element.src = 'https://radio.example/live';
      void element.play();
      await flush();
      expect(diagnostics.snapshot().current).toMatchObject({ state: 'autoplay-blocked' });
      expect(warnings).toHaveLength(1);
    });

    it('records any other play() rejection as an error naming the rejection', async () => {
      const diagnostics = new AudioStreamDiagnostics({ pageProtocol: 'https:', warn: (): void => undefined });
      diagnostics.noteRequest('http://radio.example/live');
      const element = diagnostics.wrap(() => rejecting('NotSupportedError'))();
      element.src = 'http://radio.example/live';
      void element.play();
      await flush();
      expect(diagnostics.snapshot().current).toMatchObject({
        detail: 'mixed content likely: play() rejected: NotSupportedError',
        state: 'error',
      });
    });

    it('moves to playing when the element reports it', () => {
      const harness = setup('http:');
      start(harness, 'http://radio.example/live');
      harness.created[0].emit('playing');
      expect(harness.diagnostics.snapshot().current).toMatchObject({ state: 'playing' });
    });

    it('records a refused (relative/templated) URL', () => {
      const harness = setup('https:');
      harness.diagnostics.noteRejected('%s');
      expect(harness.diagnostics.snapshot().current).toMatchObject({ state: 'rejected', url: '%s' });
    });

    it('truncates very long URLs in the readout', () => {
      const harness = setup('https:');
      harness.diagnostics.noteRequest(`https://radio.example/${'a'.repeat(300)}`);
      expect(harness.diagnostics.snapshot().current!.url).toHaveLength(120);
    });

    it('leaves the wrapped element usable by the player', () => {
      const harness = setup('http:');
      start(harness, 'http://radio.example/live');
      expect(harness.player.isPlaying()).toBe(true);
      expect(harness.created[0].src).toBe('http://radio.example/live');
    });
  });
});
