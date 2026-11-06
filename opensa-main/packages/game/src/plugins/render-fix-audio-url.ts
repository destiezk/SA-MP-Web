/**
 * Which script-supplied audio-stream URLs the browser may be handed (SA-MP RPC 41
 * PlayAudioStreamForPlayer).
 *
 * `AudioStreamPlayer` assigns the server's string straight to `<audio>.src`, and the browser resolves a
 * relative string against the APP's own origin. Stunt Earth sent an unformatted printf template
 * (`%s`), which became `GET http://localhost:5173/%s` -> 404 in the live run
 * (render-artifacts-2026-10-23 (historical report, removed)). The vanilla client hands the string to BASS, which only opens
 * absolute network URLs; anything else just fails silently. This mirrors that: an absolute http(s)
 * URL passes (returned normalised), everything else is rejected so the caller treats it as "no stream".
 */

/** Longest URL accepted — well above real stream URLs, small enough to keep junk out of the element. */
export const MAX_AUDIO_STREAM_URL_LENGTH = 2048;

/** The URL to play, or null when it is empty, relative, templated, over-long or not http(s). */
export function playableAudioStreamUrl(raw: string): null | string {
  const text = raw.trim();
  if (text === '' || text.length > MAX_AUDIO_STREAM_URL_LENGTH) {
    return null;
  }
  // Control characters / whitespace inside the string never occur in a real stream URL.
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) {
      return null;
    }
  }
  let url: URL;
  try {
    url = new URL(text); // no base: a relative reference (`%s`, `/x.mp3`, `x.mp3`) throws
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }
  if (url.hostname === '' || url.hostname.includes('%')) {
    return null; // `http://%s/…` parses on some engines with a percent-escaped host
  }

  return url.href;
}
