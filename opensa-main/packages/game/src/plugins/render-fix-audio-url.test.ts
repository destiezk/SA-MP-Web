import { describe, expect, it } from 'vitest';

import { MAX_AUDIO_STREAM_URL_LENGTH, playableAudioStreamUrl } from './render-fix-audio-url';

describe('playableAudioStreamUrl', () => {
  describe('negative cases', () => {
    it.each([
      ['an unformatted printf template (the live Stunt Earth value)', '%s'],
      ['a template with a flag', '%d'],
      ['an empty string', ''],
      ['whitespace only', '   '],
      ['a root-relative path', '/music/intro.mp3'],
      ['a bare relative file', 'intro.mp3'],
      ['a protocol-relative reference', '//example.org/a.mp3'],
      ['a templated URL', 'http://%s/stream.mp3'],
      ['a URL with an embedded space', 'http://example.org/a b.mp3'],
      ['a URL with an embedded newline', 'http://example.org/a\n.mp3'],
      ['a javascript: URL', 'javascript:alert(1)'],
      ['a data: URL', 'data:audio/mpeg;base64,AAAA'],
      ['a blob: URL', 'blob:http://localhost:5173/abc'],
      ['a file: URL', 'file:///etc/passwd'],
      ['an ftp: URL (BASS can, the page cannot)', 'ftp://example.org/a.mp3'],
      ['a scheme with no host', 'http://'],
    ])('rejects %s', (_label, raw) => {
      expect(playableAudioStreamUrl(raw)).toBeNull();
    });

    it('rejects an over-long string instead of passing it to the element', () => {
      const long = `http://example.org/${'a'.repeat(MAX_AUDIO_STREAM_URL_LENGTH)}`;

      expect(playableAudioStreamUrl(long)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('passes an absolute http and https URL (normalised)', () => {
      expect(playableAudioStreamUrl('http://example.org/a.mp3')).toBe('http://example.org/a.mp3');
      expect(playableAudioStreamUrl('https://example.org/a.mp3?x=1#t')).toBe('https://example.org/a.mp3?x=1#t');
      expect(playableAudioStreamUrl('  HTTP://Example.ORG:8000/radio  ')).toBe('http://example.org:8000/radio');
    });

    it('passes the real RevolutionX-style signed download URL shape', () => {
      const url = 'https://uc12246098f0404a6d2cb6d765a5.dl.dropboxusercontent.com/cd/0/get/AbC-d_E/file?dl=1';

      expect(playableAudioStreamUrl(url)).toBe(url);
    });
  });
});
