/**
 * SA-MP 0.3.7 / open.mp server query protocol (plain UDP, same port as the
 * game).  Wire format per the fork (SocketLayer.cpp intercepts datagrams
 * starting with "SAMP") and open.mp's Query implementation
 * (Server/Components/LegacyNetwork/Query/query.cpp):
 *
 *   request  = "SAMP" ip[4] portLE[2] opcode[1]   (11 bytes)
 *   response = "SAMP" ip[4] portLE[2] opcode[1] <opcode-specific payload>
 *
 * The first 10 response bytes echo the request.  Opcodes:
 *   'i' info, 'p' ping (4-byte nonce echoed back), 'c' players, 'r' rules,
 *   'o' open.mp extra info, 'x' RCON.
 *
 * Note: the port is written ONCE as a little-endian u16 (BASE_QUERY_SIZE = 11
 * in query.cpp); the oft-repeated "port twice" claim does not match the
 * authoritative server source.
 */
import dgram from 'node:dgram';
import dns from 'node:dns/promises';

export const QUERY_MAGIC = 'SAMP';
export const BASE_QUERY_SIZE = 11;

export interface ServerInfo {
  passworded: boolean;
  players: number;
  maxPlayers: number;
  hostname: string;
  gamemode: string;
  language: string;
}

export interface PlayerListEntry {
  name: string;
  score: number;
}

export interface QueryOptions {
  timeoutMs?: number;
}

/**
 * CP1251 high-half mapping (0x80–0xFF → Unicode) for RU server strings — SA-MP
 * servers are 8-bit clean and Russian hostnames arrive CP1251-encoded (latin1
 * decoding renders them as mojibake). Dependency-free by design (no new npm deps);
 * 0x00–0x7F are ASCII, 0x98 is formally undefined in CP1251 and passes through.
 */
const CP1251_HIGH =
  '\u0402\u0403\u201A\u0453\u201E\u2026\u2020\u2021\u20AC\u2030\u0409\u2039\u040A\u040C\u040B\u040F' +
  '\u0452\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u0098\u2122\u0459\u203A\u045A\u045C\u045B\u045F' +
  '\u00A0\u040E\u045E\u0408\u00A4\u0490\u00A6\u00A7\u0401\u00A9\u0404\u00AB\u00AC\u00AD\u00AE\u0407' +
  '\u00B0\u00B1\u0406\u0456\u0491\u00B5\u00B6\u00B7\u0451\u2116\u0454\u00BB\u0458\u0405\u0455\u0457' +
  '\u0410\u0411\u0412\u0413\u0414\u0415\u0416\u0417\u0418\u0419\u041A\u041B\u041C\u041D\u041E\u041F' +
  '\u0420\u0421\u0422\u0423\u0424\u0425\u0426\u0427\u0428\u0429\u042A\u042B\u042C\u042D\u042E\u042F' +
  '\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043A\u043B\u043C\u043D\u043E\u043F' +
  '\u0440\u0441\u0442\u0443\u0444\u0445\u0446\u0447\u0448\u0449\u044A\u044B\u044C\u044D\u044E\u044F';

/** Decode a query string byte per CP1251 (ASCII + the table above). */
function decodeCp1251(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    s += b < 0x80 ? String.fromCharCode(b) : CP1251_HIGH[b - 0x80];
  }
  return s;
}

class Cursor {
  private off = 0;
  constructor(private readonly buf: Uint8Array) {}
  get remaining(): number {
    return this.buf.length - this.off;
  }
  u8(): number {
    if (this.remaining < 1) throw new Error('query response truncated');
    return this.buf[this.off++];
  }
  u16(): number {
    const v = this.u8() | (this.u8() << 8);
    return v;
  }
  i32(): number {
    const b = [this.u8(), this.u8(), this.u8(), this.u8()];
    return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) | 0;
  }
  u32(): number {
    return this.i32() >>> 0;
  }
  /** u32 length prefix + raw bytes, decoded as CP1251 (RU hostnames; ASCII is a subset). */
  string(): string {
    const len = this.u32();
    if (len > this.remaining) throw new Error('query response truncated (string)');
    const s = decodeCp1251(this.buf.subarray(this.off, this.off + len));
    this.off += len;
    return s;
  }
  bytes(n: number): Uint8Array {
    if (this.remaining < n) throw new Error('query response truncated');
    const out = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return out;
  }
}

function buildQueryPacket(host: string, port: number, opcode: string, extra: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (opcode.length !== 1) throw new Error('opcode must be a single character');
  const out = new Uint8Array(BASE_QUERY_SIZE + extra.length);
  out.set([0x53, 0x41, 0x4d, 0x50], 0); // "SAMP"
  const quad = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (quad) {
    out[4] = Number(quad[1]);
    out[5] = Number(quad[2]);
    out[6] = Number(quad[3]);
    out[7] = Number(quad[4]);
  } else {
    // non-IPv4 host: zeros (server only echoes these bytes back)
    out[4] = out[5] = out[6] = out[7] = 0;
  }
  out[8] = port & 0xff;
  out[9] = (port >> 8) & 0xff;
  out[10] = opcode.charCodeAt(0) & 0xff;
  out.set(extra, BASE_QUERY_SIZE);
  return out;
}

/** Send one query and await the first matching response datagram. */
export async function rawQuery(
  host: string,
  port: number,
  opcode: 'i' | 'p' | 'c' | 'r' | 'o',
  opts: QueryOptions & { extra?: Uint8Array; attempts?: number } = {},
): Promise<Uint8Array> {
  // Some public servers validate the echoed IP bytes (M6 finding, 2026-10-16: GalaxY RPG
  // answered by IP literal but dropped the zero-IP form a hostname produced), so resolve
  // hostnames to the IPv4 the datagram actually goes to before building the header.
  const address = await resolveIPv4(host);
  return new Promise((resolve, reject) => {
    const timeoutMs = opts.timeoutMs ?? 2_000;
    const attempts = opts.attempts ?? 3;
    const socket = dgram.createSocket('udp4');
    const req = buildQueryPacket(address, port, opcode, opts.extra);
    let attempt = 0;
    let timer: NodeJS.Timeout | null = null;

    const fail = (err: Error) => {
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      reject(err);
    };
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        attempt++;
        if (attempt >= attempts) {
          fail(new Error(`query '${opcode}' to ${host}:${port} timed out`));
          return;
        }
        send();
      }, Math.ceil(timeoutMs / attempts));
    };
    const send = () => {
      socket.send(req, port, address, () => arm());
    };

    socket.on('message', (msg: Buffer) => {
      const bytes = new Uint8Array(msg);
      if (
        bytes.length > BASE_QUERY_SIZE &&
        bytes[0] === 0x53 &&
        bytes[1] === 0x41 &&
        bytes[2] === 0x4d &&
        bytes[3] === 0x50 &&
        bytes[10] === req[10]
      ) {
        if (timer) clearTimeout(timer);
        try {
          socket.close();
        } catch {
          /* already closed */
        }
        resolve(bytes);
      }
    });
    socket.on('error', (err: Error) => fail(err));
    socket.bind(0, '0.0.0.0', () => send());
  });
}

/** The IPv4 literal a host resolves to (literals pass through; a failed lookup keeps the name — the zero-IP header). */
async function resolveIPv4(host: string): Promise<string> {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return host;
  }
  try {
    const { address } = await dns.lookup(host, { family: 4 });
    return address;
  } catch {
    return host;
  }
}

/** 'i' — basic server info. */
export async function queryInfo(host: string, port: number, opts: QueryOptions = {}): Promise<ServerInfo> {
  const res = await rawQuery(host, port, 'i', opts);
  const c = new Cursor(res.subarray(BASE_QUERY_SIZE));
  const passworded = c.u8() !== 0;
  const players = c.u16();
  const maxPlayers = c.u16();
  const hostname = c.string();
  const gamemode = c.string();
  const language = c.string();
  return { passworded, players, maxPlayers, hostname, gamemode, language };
}

/** 'p' — round-trip ping in milliseconds (echoed 4-byte nonce). */
export async function queryPing(host: string, port: number, opts: QueryOptions = {}): Promise<number> {
  const nonce = new Uint8Array(4);
  for (let i = 0; i < 4; i++) nonce[i] = (Math.random() * 256) | 0;
  const t0 = Date.now();
  const res = await rawQuery(host, port, 'p', { ...opts, extra: nonce });
  const echo = res.subarray(BASE_QUERY_SIZE, BASE_QUERY_SIZE + 4);
  for (let i = 0; i < 4; i++) {
    if (echo[i] !== nonce[i]) throw new Error('ping nonce mismatch');
  }
  return Date.now() - t0;
}

/** 'c' — player list (server may cap it). */
export async function queryPlayers(host: string, port: number, opts: QueryOptions = {}): Promise<PlayerListEntry[]> {
  const res = await rawQuery(host, port, 'c', opts);
  const c = new Cursor(res.subarray(BASE_QUERY_SIZE));
  const count = c.u16();
  const players: PlayerListEntry[] = [];
  for (let i = 0; i < count && c.remaining > 0; i++) {
    const nameLen = c.u8();
    if (c.remaining < nameLen + 4) break;
    let name = '';
    for (let k = 0; k < nameLen; k++) name += String.fromCharCode(c.u8());
    const score = c.i32();
    players.push({ name, score });
  }
  return players;
}

/** 'r' — server rules (key/value pairs). */
export async function queryRules(
  host: string,
  port: number,
  opts: QueryOptions = {},
): Promise<Record<string, string>> {
  const res = await rawQuery(host, port, 'r', opts);
  const c = new Cursor(res.subarray(BASE_QUERY_SIZE));
  const count = c.u16();
  const rules: Record<string, string> = {};
  for (let i = 0; i < count && c.remaining > 0; i++) {
    const kLen = c.u8();
    let key = '';
    for (let k = 0; k < kLen; k++) key += String.fromCharCode(c.u8());
    const vLen = c.u8();
    let value = '';
    for (let k = 0; k < vLen; k++) value += String.fromCharCode(c.u8());
    rules[key] = value;
  }
  return rules;
}
