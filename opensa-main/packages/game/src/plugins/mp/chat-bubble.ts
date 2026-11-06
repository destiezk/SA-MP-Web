import type { ChatBubbleEvent } from '@samp-web/client/samp-session.js';
import type { Colour } from '@samp-web/netcode/index.js';

/** One live chat bubble (RPC 59 SetPlayerChatBubble) above a remote player. */
export interface ChatBubble {
  /** 0xRRGGBBAA — the convention the app's nametag/bubble canvas builders take. */
  readonly color: number;
  /** Culled past this distance from the local player (GTA units). */
  readonly drawDistance: number;
  /** When the bubble disappears (ms, in the caller's clock domain). */
  readonly expireAtMs: number;
  readonly text: string;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * The chat bubbles the script put above remote players (RPC 59): one per
 * player (a new one replaces the current at once — vanilla semantics), each
 * gone `ExpireTime` ms after it arrived. Pure state against an injected
 * clock: no timers, no scene — {@link MpWorld} attaches/culls the sprites.
 */
export class ChatBubbleStore {
  private readonly bubbles = new Map<number, ChatBubble>();

  /** Drop every bubble (disconnect reset). */
  clear(): void {
    this.bubbles.clear();
  }

  /** The player's live bubble; null when none — an expired one is dropped on the way out. */
  get(playerId: number, nowMs: number): ChatBubble | null {
    const bubble = this.bubbles.get(playerId);
    if (bubble === undefined) {
      return null;
    }
    if (nowMs >= bubble.expireAtMs) {
      this.bubbles.delete(playerId);

      return null;
    }

    return bubble;
  }

  /** Forget a player's bubble (stream-out: the sprite dies with the entity). */
  remove(playerId: number): void {
    this.bubbles.delete(playerId);
  }

  /** RPC 59: store (replacing) the player's bubble; returns the stored entry. */
  set(event: ChatBubbleEvent, nowMs: number): ChatBubble {
    const bubble: ChatBubble = {
      color: bubbleColorOf(event.Col),
      drawDistance: event.DrawDistance,
      expireAtMs: nowMs + event.ExpireTime,
      text: event.Text,
    };
    this.bubbles.set(event.PlayerID, bubble);

    return bubble;
  }

  /** Every live bubble by player id (expired ones are dropped first; no allocation). */
  visible(nowMs: number): ReadonlyMap<number, ChatBubble> {
    for (const [playerId, bubble] of this.bubbles) {
      if (nowMs >= bubble.expireAtMs) {
        this.bubbles.delete(playerId);
      }
    }

    return this.bubbles;
  }
}

/** The wire colour (0-255 channels) packed as 0xRRGGBBAA. */
export function bubbleColorOf(col: Colour): number {
  return ((col.r << 24) | (col.g << 16) | (col.b << 8) | col.a) >>> 0;
}

/** Whether `at` lies within `drawDistance` of `from` (squared compare: no sqrt per entity per frame). */
export function withinDrawDistance(from: Vec3, at: Vec3, drawDistance: number): boolean {
  const dx = at.x - from.x;
  const dy = at.y - from.y;
  const dz = at.z - from.z;

  return dx * dx + dy * dy + dz * dz <= drawDistance * drawDistance;
}
