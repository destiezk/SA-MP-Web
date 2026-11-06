import type { TextEncoding } from '@samp-web/client/cp1251.js';
import type { ChatMessage } from '@samp-web/client/samp-session.js';

import { unrepresentableChars } from '@samp-web/client/cp1251.js';

/** Local client notice colour (0xRRGGBBAA): orange, distinct from server chat. */
const NOTICE_COLOR = 0xff9a3cff;
/** SampSession.chat cuts the line to this many characters before encoding. */
const CHAT_LIMIT = 128;

const ENCODING_LABELS: Record<TextEncoding, string> = {
  auto: 'Auto',
  'windows-1251': 'Windows-1251',
  'windows-1252': 'Windows-1252',
};

export type TextLossSource = 'chat' | 'dialog';

/**
 * A local chat line telling the user that typed characters cannot be represented in the session's
 * text encoding and go out as "?" (the session replaces them, never drops them). Null when nothing is
 * lost. A plain chat line lists the characters; a `/command` line (`/login <password>`) and dialog input
 * (often a password) only get a count, so a secret is never echoed into the on-screen chat log.
 */
export function textLossNotice(text: string, encoding: TextEncoding, source: TextLossSource): ChatMessage | null {
  const lost = unrepresentableChars(source === 'chat' ? text.slice(0, CHAT_LIMIT) : text, encoding);
  if (lost.length === 0) {
    return null;
  }
  const label = ENCODING_LABELS[encoding];
  const countOf = (what: string): string => `${lost.length} character${lost.length === 1 ? '' : 's'} of your ${what}`;
  let detail: string;
  if (source === 'dialog') {
    detail = countOf('dialog input');
  } else if (text.startsWith('/')) {
    detail = countOf('command');
  } else {
    detail = lost.map((char) => `"${char}"`).join(' ');
  }

  return {
    color: NOTICE_COLOR,
    text: `[Client] ${detail} cannot be sent in the ${label} text encoding and went out as "?".`,
  };
}
