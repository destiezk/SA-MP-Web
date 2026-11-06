/**
 * Minimal WebRTC signaling for the bridge — EXPERIMENTAL.
 *
 * The WebRTC transport (src/raknet/webrtc-transport.ts) needs a way for two
 * peers to exchange SDP offers/answers and ICE candidates before a DataChannel
 * can carry RakNet datagrams.  Browsers cannot do that out of band, so the
 * bridge offers tiny "signaling rooms" on the same WebSocket port:
 *
 *   ws://HOST:PORT/?signal=ROOM
 *
 * Room contract (server side, implemented here; client side below):
 *   - at most 2 peers per room; a third connection is rejected with 4409.
 *   - when the room fills, BOTH peers receive one text frame
 *       {"type":"peer-joined","role":"initiator"}   (the peer that was first)
 *       {"type":"peer-joined","role":"joiner"}      (the peer that arrived second)
 *     The initiator creates the offer; the joiner waits for it — deterministic,
 *     no offer glare.
 *   - every TEXT frame sent by one peer is forwarded verbatim to the other
 *     (JSON is conventional — {type:"offer"|"answer"|"candidate", ...} — but
 *     the hub does not interpret payloads).
 *   - when a peer disconnects, the other receives {"type":"peer-left"}.
 *   - idle connections are closed after idleTimeoutMs, like relay sessions.
 *
 * The client half (SignalClient) uses the GLOBAL WebSocket (browser and
 * Node >= 22), so the same code drives both ends of a test.
 */
// Type-only import of the ws server-side socket shape.  Note the name: the
// CLIENT half below uses the GLOBAL WebSocket (browser / Node >= 22), so the
// ws class must not shadow it.
import type { WebSocket as WsSocket } from 'ws';

export interface SignalHubOptions {
  /** Close signaling connections idle for this long (default 60 s). */
  idleTimeoutMs?: number;
  /** Maximum peers per room (default 2: initiator + joiner). */
  maxRoomSize?: number;
}

export interface SignalRoomInfo {
  id: string;
  peers: number;
}

interface RoomPeer {
  ws: WsSocket;
  idleTimer: NodeJS.Timeout | undefined;
}

interface Room {
  peers: RoomPeer[];
}

export interface SignalHub {
  /** Route a connection whose URL had ?signal=ROOM into its room. */
  handleConnection(ws: WsSocket, roomId: string): void;
  /** Live snapshot of rooms (for introspection/tests). */
  rooms(): SignalRoomInfo[];
  /** Close every signaling connection (bridge shutdown). */
  closeAll(code?: number, reason?: string): void;
}

function sendJson(ws: WsSocket, msg: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  // not open: peer is gone; the room logic below will observe 'close'
}

/**
 * Server-side signaling hub.  Instantiate once per bridge; each WebSocket
 * connection joins exactly one room and stays there until it closes.
 */
export function createSignalHub(opts: SignalHubOptions = {}): SignalHub {
  const idleTimeoutMs = opts.idleTimeoutMs ?? 60_000;
  const maxRoomSize = opts.maxRoomSize ?? 2;
  const rooms = new Map<string, Room>();

  function armIdle(ws: WsSocket, timer: NodeJS.Timeout | undefined): NodeJS.Timeout {
    if (timer !== undefined) clearTimeout(timer);
    return setTimeout(() => {
      // idle: close on both ends; the room prunes itself via 'close'
      try {
        ws.close(4408, 'idle timeout');
      } catch {
        /* already closed */
      }
    }, idleTimeoutMs);
  }

  function leave(room: Room, peer: RoomPeer): void {
    clearTimeout(peer.idleTimer);
    room.peers = room.peers.filter((p) => p !== peer);
    if (room.peers.length === 0) {
      for (const [id, r] of rooms) if (r === room) rooms.delete(id);
      return;
    }
    for (const other of room.peers) sendJson(other.ws, { type: 'peer-left' });
  }

  const hub: SignalHub = {
    handleConnection(ws, rawRoomId): void {
      const roomId = rawRoomId.trim().slice(0, 64);
      if (roomId.length === 0) {
        try {
          ws.send(JSON.stringify({ bridge: 'error', code: 4400, message: 'empty signal room' }));
          ws.close(4400, 'empty signal room');
        } catch {
          /* ignore */
        }
        return;
      }
      const room = rooms.get(roomId) ?? { peers: [] };
      rooms.set(roomId, room);
      if (room.peers.length >= maxRoomSize) {
        try {
          ws.send(JSON.stringify({ bridge: 'error', code: 4409, message: `signal room "${roomId}" is full` }));
          ws.close(4409, 'signal room full');
        } catch {
          /* ignore */
        }
        if (room.peers.length === 0) rooms.delete(roomId);
        return;
      }

      const isFirst = room.peers.length === 0;
      const peer: RoomPeer = { ws, idleTimer: undefined };
      peer.idleTimer = armIdle(ws, peer.idleTimer);
      room.peers.push(peer);

      if (!isFirst) {
        // room filled: announce roles so the initiator (first peer) offers
        for (const p of room.peers) {
          sendJson(p.ws, { type: 'peer-joined', role: p === peer ? 'joiner' : 'initiator' });
        }
      }

      ws.on('message', (data, isBinary) => {
        peer.idleTimer = armIdle(ws, peer.idleTimer);
        if (isBinary) return; // signaling is text (JSON) only
        const text = data.toString();
        for (const other of room.peers) {
          if (other !== peer && other.ws.readyState === other.ws.OPEN) other.ws.send(text);
        }
      });
      ws.on('close', () => leave(room, peer));
      ws.on('error', () => leave(room, peer));
    },

    rooms(): SignalRoomInfo[] {
      return Array.from(rooms.entries(), ([id, r]) => ({ id, peers: r.peers.length }));
    },

    closeAll(code = 1001, reason = 'bridge shutting down'): void {
      for (const room of rooms.values()) {
        for (const p of room.peers) {
          clearTimeout(p.idleTimer);
          try {
            p.ws.close(code, reason);
          } catch {
            /* ignore */
          }
        }
      }
      rooms.clear();
    },
  };

  return hub;
}

// ---------------------------------------------------------------------------
// Client side (global WebSocket — browser and Node >= 22, no dependencies)
// ---------------------------------------------------------------------------

/** {"type":"peer-joined","role":...} — emitted by the hub when a room fills. */
export interface PeerJoined {
  type: 'peer-joined';
  role: 'initiator' | 'joiner';
}

export interface PeerLeft {
  type: 'peer-left';
}

/** Any other JSON object is a forwarded peer message (offer/answer/candidate). */
export type SignalClientMessage = PeerJoined | PeerLeft | Record<string, unknown>;

export interface SignalClientOptions {
  /** Fail waitOpen/waitPeerJoined after this long (default 10 s). */
  timeoutMs?: number;
}

/**
 * Browser-side signaling client.  Pair with a WebRTCTransport:
 *
 *   const signal = new SignalClient("ws://127.0.0.1:8765/?signal=demo");
 *   const pc = new RTCPeerConnection({ iceServers: [...] });
 *   const transport = new WebRTCTransport({ peerConnection: pc });
 *   const role = await signal.waitPeerJoined();
 *   if (role === "initiator") {
 *     await pc.setLocalDescription(await pc.createOffer());
 *     signal.send({ type: "offer", sdp: pc.localDescription });
 *   }
 *   signal.onMessage((msg) => { /* answer / ice candidate handling *\/ });
 */
export class SignalClient {
  private ws: WebSocket;
  private closedByUs = false;
  private closeNotified = false;
  private readonly closeListeners = new Set<(reason: string) => void>();
  private openTimer: ReturnType<typeof setTimeout> | undefined;
  private rejectOpen: ((error: Error) => void) | null = null;
  private openPromise: Promise<void>;
  private listeners: Array<(msg: SignalClientMessage) => void> = [];

  constructor(url: string, opts: SignalClientOptions = {}) {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    this.ws = new WebSocket(url);
    this.ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      let msg: unknown;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg !== null && typeof msg === 'object') {
        for (const cb of this.listeners) cb(msg as SignalClientMessage);
      }
    };
    this.ws.onerror = () => undefined; // surfaced via onclose / waitOpen
    this.openPromise = new Promise<void>((resolve, reject) => {
      this.rejectOpen = reject;
      const timer = this.openTimer = setTimeout(() => {
        try {
          this.ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error(`signal connection to ${url} timed out`));
      }, timeoutMs);
      this.ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      this.ws.onclose = (event) => {
        clearTimeout(timer);
        const reason = `WebRTC signaling socket closed (${event.code}: ${event.reason || 'peer disconnected'})`;
        if (!this.closedByUs) reject(new Error(reason));
        this.notifyClose(reason);
      };
    });
    // a caller that never awaits `waitOpen` must not get an unhandled rejection
    void this.openPromise.catch(() => undefined);
  }

  /** Resolves once the WebSocket is open. */
  waitOpen(): Promise<void> {
    return this.openPromise;
  }

  /** Resolves with our role once a second peer joins the room. */
  async waitPeerJoined(timeoutMs = 10_000): Promise<'initiator' | 'joiner'> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no peer joined the signal room')), timeoutMs);
      this.listeners.push((msg) => {
        if (
          msg !== null &&
          typeof msg === 'object' &&
          (msg as PeerJoined).type === 'peer-joined' &&
          ((msg as PeerJoined).role === 'initiator' || (msg as PeerJoined).role === 'joiner')
        ) {
          clearTimeout(timer);
          resolve((msg as PeerJoined).role);
        }
      });
    });
  }

  /** Subscribe to every JSON message from the hub / the other peer. */
  onMessage(cb: (msg: SignalClientMessage) => void): void {
    this.listeners.push(cb);
  }

  /** Send a JSON message to the other peer (forwarded verbatim by the hub). */
  send(msg: unknown): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Signal lifecycle, including allowlist refusal and a lost signaling socket after open. */
  onClose(callback: (reason: string) => void): () => void {
    this.closeListeners.add(callback);
    return () => { this.closeListeners.delete(callback); };
  }

  private notifyClose(reason: string): void {
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.listeners = [];
    for (const callback of this.closeListeners) callback(reason);
    this.closeListeners.clear();
  }

  close(): void {
    if (this.closedByUs) return;
    this.closedByUs = true;
    clearTimeout(this.openTimer);
    this.rejectOpen?.(new Error('signal client closed'));
    this.notifyClose('WebRTC signaling socket closed');
    try {
      this.ws.close(1000, 'signal client closed');
    } catch {
      /* ignore */
    }
  }
}
