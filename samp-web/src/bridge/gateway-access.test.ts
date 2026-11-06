/**
 * Gateway access control against the REAL bridge (loopback, ephemeral ports):
 * Origin / token / target-policy / session-limit enforcement on the upgrade
 * path and on signal-room joins.  Negatives first in every group.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { AccessConfigError } from './access.js';
import { startBridge, type BridgeHandle, type BridgeOptions } from './server.js';
import type { RtcAnswerConnectionLike } from './webrtc-relay.js';

interface UdpEcho {
  port: number;
  received: number;
  dispose(): void;
}

function startUdpEcho(): Promise<UdpEcho> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const echo: UdpEcho = { port: 0, received: 0, dispose: () => socket.close() };
    socket.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      echo.received++;
      socket.send(msg, rinfo.port, rinfo.address);
    });
    socket.bind(0, '127.0.0.1', () => {
      echo.port = socket.address().port;
      resolve(echo);
    });
  });
}

async function waitFor(what: string, check: () => boolean, timeoutMs = 4000): Promise<void> {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

type Attempt =
  | { kind: 'refused'; status: number }
  | { kind: 'open'; ws: WebSocket; protocol: string; texts: string[]; binaries: Buffer[]; closed: Promise<{ code: number; reason: string }> };

/** Open a WebSocket and report either the HTTP refusal status or the open socket. */
function attempt(url: string, opts: { origin?: string; protocols?: string[]; headers?: Record<string, string>; rejectUnauthorized?: boolean } = {}): Promise<Attempt> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.origin !== undefined) headers.Origin = opts.origin;
    const ws = new WebSocket(url, opts.protocols, { headers, rejectUnauthorized: opts.rejectUnauthorized });
    const texts: string[] = [];
    const binaries: Buffer[] = [];
    const closed = new Promise<{ code: number; reason: string }>((res) => {
      ws.once('close', (code: number, reason: Buffer) => res({ code, reason: reason.toString() }));
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) binaries.push(data as Buffer);
      else texts.push(String(data));
    });
    ws.once('open', () => resolve({ kind: 'open', ws, protocol: ws.protocol, texts, binaries, closed }));
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      resolve({ kind: 'refused', status: res.statusCode ?? 0 });
    });
    ws.once('error', (err: Error) => {
      if (!/Unexpected server response/.test(err.message)) reject(err);
    });
  });
}

function mustOpen(a: Attempt): Extract<Attempt, { kind: 'open' }> {
  assert.equal(a.kind, 'open', a.kind === 'refused' ? `refused with HTTP ${a.status}` : undefined);
  return a as Extract<Attempt, { kind: 'open' }>;
}

function mustRefuse(a: Attempt, status: number): void {
  if (a.kind === 'open') {
    a.ws.close();
    assert.fail(`expected HTTP ${status}, but the upgrade succeeded`);
  }
  assert.equal(a.status, status);
}

async function withBridge(opts: BridgeOptions, fn: (b: BridgeHandle) => Promise<void>): Promise<void> {
  const b = await startBridge({ port: 0, ...opts });
  try {
    await fn(b);
  } finally {
    await b.close();
  }
}

const base = (b: BridgeHandle, query: string): string => `ws://127.0.0.1:${b.port}/?${query}`;

describe('startBridge refuses invalid access configuration before binding', () => {
  test('bad allowlist, wildcard origin in public mode, empty token', async () => {
    await assert.rejects(startBridge({ port: 0, allowTargets: '127.0.0.1' }), AccessConfigError);
    await assert.rejects(startBridge({ port: 0, allowTargets: '' }), AccessConfigError);
    await assert.rejects(startBridge({ port: 0, publicMode: true, allowedOrigins: '*' }), AccessConfigError);
    await assert.rejects(startBridge({ port: 0, accessToken: '' }), AccessConfigError);
  });
});

describe('Origin allowlist', () => {
  test('missing / foreign / look-alike origins are refused with 403; the listed one passes', async () => {
    await withBridge({ allowedOrigins: 'https://play.example.com' }, async (b) => {
      const url = base(b, 'target=203.0.113.7:7777');
      mustRefuse(await attempt(url), 403);
      mustRefuse(await attempt(url, { origin: 'https://evil.example' }), 403);
      mustRefuse(await attempt(url, { origin: 'https://play.example.com.evil.example' }), 403);
      mustRefuse(await attempt(url, { origin: 'http://play.example.com' }), 403);
      mustRefuse(await attempt(url, { origin: 'null' }), 403);
      assert.equal(b.activeConnections(), 0, 'refusals hold no slot');
      const ok = mustOpen(await attempt(url, { origin: 'https://play.example.com' }));
      ok.ws.close();
      await ok.closed;
    });
  });
  test('allowMissingOrigin admits non-browser clients but still refuses foreign origins', async () => {
    await withBridge({ allowedOrigins: 'https://play.example.com', allowMissingOrigin: true }, async (b) => {
      const url = base(b, 'target=203.0.113.7:7777');
      const ok = mustOpen(await attempt(url));
      ok.ws.close();
      mustRefuse(await attempt(url, { origin: 'https://evil.example' }), 403);
    });
  });
  test('no origin policy configured: any (or no) Origin is accepted as before', async () => {
    await withBridge({}, async (b) => {
      const a = mustOpen(await attempt(base(b, 'target=203.0.113.7:7777'), { origin: 'https://anything.example' }));
      a.ws.close();
    });
  });
});

describe('access token', () => {
  const token = 'tok-0123456789abcdef0123456789abcdef';
  test('missing / wrong / truncated / extended token -> 401; nothing is opened', async () => {
    await withBridge({ accessToken: token }, async (b) => {
      mustRefuse(await attempt(base(b, 'target=203.0.113.7:7777')), 401);
      mustRefuse(await attempt(base(b, 'target=203.0.113.7:7777&token=')), 401);
      mustRefuse(await attempt(base(b, 'target=203.0.113.7:7777&token=wrong')), 401);
      mustRefuse(await attempt(base(b, `target=203.0.113.7:7777&token=${token.slice(0, -1)}`)), 401);
      mustRefuse(await attempt(base(b, `target=203.0.113.7:7777&token=${token}x`)), 401);
      mustRefuse(await attempt(base(b, 'target=203.0.113.7:7777'), { protocols: ['samp-bridge', 'bridge-token.wrong'] }), 401);
      mustRefuse(await attempt(base(b, 'signal=room1')), 401);
      assert.equal(b.sessions().length, 0);
    });
  });
  test('?token= and Sec-WebSocket-Protocol both authenticate; the token is never echoed or logged', async () => {
    const logs: string[] = [];
    await withBridge({ accessToken: token, log: (...a) => logs.push(a.join(' ')) }, async (b) => {
      const q = mustOpen(await attempt(base(b, `target=203.0.113.7:7777&token=${token}`)));
      const p = mustOpen(await attempt(base(b, 'target=203.0.113.7:7777'), { protocols: ['samp-bridge', `bridge-token.${token}`] }));
      assert.equal(p.protocol, 'samp-bridge', 'server selects the neutral subprotocol, not the secret one');
      mustRefuse(await attempt(base(b, 'target=203.0.113.7:7777&token=nope')), 401);
      mustRefuse(await attempt(base(b, 'target=203.0.113.7:7777'), { protocols: ['samp-bridge', 'bridge-token.nope-secret'] }), 401);
      const s = mustOpen(await attempt(base(b, `signal=r&token=${token}`)));
      for (const a of [q, p, s]) a.ws.close();
    });
    const joined = logs.join('\n');
    assert.ok(!joined.includes(token), 'token must not be logged');
    assert.ok(!joined.includes('nope'), 'wrong tokens must not be logged either');
    assert.ok(joined.includes('missing or wrong access token'), 'refusal is logged without the value');
  });
});

describe('target policy on relay sessions', () => {
  test('blockInternalTargets: internal targets close 4403 (error frame first); public targets relay', async () => {
    await withBridge({ blockInternalTargets: true }, async (b) => {
      for (const target of ['127.0.0.1:7777', '10.1.2.3:7777', '169.254.169.254:80', '192.168.0.1:7777', '0.0.0.0:7777', '2130706433:7777', '0x7f000001:7777', '127.1:7777']) {
        const a = mustOpen(await attempt(base(b, `target=${target}`)));
        const closed = await a.closed;
        assert.equal(closed.code, 4403, target);
        assert.equal(closed.reason, 'target not allowed', 'generic reason (no internal detail)');
        assert.match(a.texts[0] ?? '', /"code":4403/);
        assert.equal(b.sessions().length, 0, target);
      }
      const pub = mustOpen(await attempt(base(b, 'target=203.0.113.7:7777')));
      await waitFor('relay created', () => b.sessions().length === 1);
      pub.ws.close();
      await pub.closed;
    });
  });
  test('malformed targets keep their 4400', async () => {
    await withBridge({ blockInternalTargets: true }, async (b) => {
      for (const target of ['nope', '127.0.0.1:0', '203.0.113.7:70000', '%5B::1%5D:7777', '']) {
        const a = mustOpen(await attempt(base(b, `target=${target}`)));
        assert.equal((await a.closed).code, 4400, JSON.stringify(target));
      }
    });
  });
  test('allowlist: unlisted host/port -> 4403 (even for public hosts); listed (IP/CIDR) target relays through UDP', async () => {
    const echo = await startUdpEcho();
    try {
      await withBridge({ allowTargets: `127.0.0.1:${echo.port},203.0.113.0/24:7777` }, async (b) => {
        for (const target of [`127.0.0.1:${echo.port + 1}`, '127.0.0.2:' + echo.port, '203.0.113.7:7778', '198.51.100.1:7777']) {
          const a = mustOpen(await attempt(base(b, `target=${target}`)));
          assert.equal((await a.closed).code, 4403, target);
        }
        const ok = mustOpen(await attempt(base(b, `target=127.0.0.1:${echo.port}`)));
        ok.ws.send(Buffer.from([1, 2, 3]));
        await waitFor('echo', () => ok.binaries.length === 1);
        assert.deepEqual([...ok.binaries[0]], [1, 2, 3]);
        ok.ws.close();
        await ok.closed;
      });
    } finally {
      echo.dispose();
    }
  });
  test('hostnames: rebinding to loopback is refused; name resolved ONCE and the UDP socket connects to that IP', async () => {
    const echo = await startUdpEcho();
    try {
      let calls = 0;
      const lookups: string[] = [];
      const lookup = async (host: string): Promise<string[]> => {
        lookups.push(host);
        calls++;
        if (host === 'rebind.test') return ['127.0.0.1'];
        if (host === 'game.test') return calls === 1 ? ['127.0.0.1'] : ['10.0.0.9']; // a second lookup would "rebind"
        throw new Error(`ENOTFOUND ${host}`);
      };
      // rule names the IP, not the hostname: only the resolved address can match
      await withBridge({ allowTargets: `127.0.0.1:${echo.port}`, lookup }, async (b) => {
        const denied = mustOpen(await attempt(base(b, 'target=rebind.test:9')));
        assert.equal((await denied.closed).code, 4403, 'resolves to loopback on a port the allowlist does not name');
        calls = 0;
        const ok = mustOpen(await attempt(base(b, `target=game.test:${echo.port}`)));
        ok.ws.send(Buffer.from([9]));
        await waitFor('echo via the pinned address', () => ok.binaries.length === 1);
        assert.equal(calls, 1, 'exactly one lookup per session (no re-resolve at connect)');
        ok.ws.close();
        await ok.closed;
        const gone = mustOpen(await attempt(base(b, 'target=nxdomain.test:7777')));
        assert.equal((await gone.closed).code, 1011, 'unresolvable keeps the legacy 1011');
      });
    } finally {
      echo.dispose();
    }
  });
  for (const [label, opts] of [
    ['no options (loopback bind)', {}],
    ['publicMode without any restriction option', { publicMode: true }],
  ] as const) {
    test(`default: ${label} accepts ANY valid target exactly as before (127.x, 10.x, 192.168.x, 169.254.x, hostname, public)`, async () => {
      const echo = await startUdpEcho();
      try {
        await withBridge({ ...opts }, async (b) => {
          const lo = mustOpen(await attempt(base(b, `target=127.0.0.1:${echo.port}`)));
          lo.ws.send(Buffer.from([7]));
          await waitFor('echo', () => lo.binaries.length === 1);
          const name = mustOpen(await attempt(base(b, `target=localhost:${echo.port}`)));
          name.ws.send(Buffer.from([8]));
          await waitFor('echo via hostname', () => name.binaries.length === 1);
          const others = [];
          for (const t of ['10.1.2.3:7777', '192.168.1.20:7777', '169.254.169.254:80', '172.16.0.5:7777', '203.0.113.7:7777']) {
            others.push(mustOpen(await attempt(base(b, `target=${t}`))));
          }
          await waitFor('7 sessions', () => b.sessions().length === 7);
          for (const a of [lo, name, ...others]) a.ws.close();
        });
      } finally {
        echo.dispose();
      }
    });
  }
  test('an allowlist alone does not block private ranges: a listed 192.168 / 127.x target relays', async () => {
    await withBridge({ allowTargets: '*:7777,192.168.1.20:7778' }, async (b) => {
      const a = mustOpen(await attempt(base(b, 'target=10.1.2.3:7777')));
      const c = mustOpen(await attempt(base(b, 'target=192.168.1.20:7778')));
      await waitFor('2 sessions', () => b.sessions().length === 2);
      const d = mustOpen(await attempt(base(b, 'target=10.1.2.3:7778')));
      assert.equal((await d.closed).code, 4403);
      a.ws.close();
      c.ws.close();
    });
  });
});

describe('session limits', () => {
  test('per-IP cap -> 429, slot returns when the session ends', async () => {
    await withBridge({ limits: { maxSessionsPerIp: 2 } }, async (b) => {
      const url = base(b, 'target=203.0.113.7:7777');
      const a1 = mustOpen(await attempt(url));
      const a2 = mustOpen(await attempt(url));
      mustRefuse(await attempt(url), 429);
      assert.equal(b.activeConnections(), 2);
      a1.ws.close();
      await a1.closed;
      await waitFor('slot released', () => b.activeConnections() === 1);
      const a3 = mustOpen(await attempt(url));
      a2.ws.close();
      a3.ws.close();
    });
  });
  test('total cap -> 503', async () => {
    await withBridge({ limits: { maxSessions: 1 } }, async (b) => {
      const url = base(b, 'target=203.0.113.7:7777');
      const a1 = mustOpen(await attempt(url));
      mustRefuse(await attempt(url), 503);
      a1.ws.close();
    });
  });
  test('new-session rate limit -> 429 (rejected attempts by other checks still count as attempts only when accepted)', async () => {
    await withBridge({ limits: { rateMax: 3, rateWindowMs: 60_000 } }, async (b) => {
      const url = base(b, 'target=203.0.113.7:7777');
      const open: Array<Extract<Attempt, { kind: 'open' }>> = [];
      for (let i = 0; i < 3; i++) open.push(mustOpen(await attempt(url)));
      mustRefuse(await attempt(url), 429);
      for (const a of open) a.ws.close();
    });
  });
  test('signal-room connections hold slots too', async () => {
    await withBridge({ limits: { maxSessionsPerIp: 1 } }, async (b) => {
      const s = mustOpen(await attempt(base(b, 'signal=room')));
      mustRefuse(await attempt(base(b, 'target=203.0.113.7:7777')), 429);
      s.ws.close();
    });
  });
  test('X-Forwarded-For is honoured only with trustProxy (last entry); otherwise the socket address is the key', async () => {
    const url = (b: BridgeHandle) => base(b, 'target=203.0.113.7:7777');
    await withBridge({ limits: { maxSessionsPerIp: 1 }, trustProxy: true }, async (b) => {
      const a = mustOpen(await attempt(url(b), { headers: { 'X-Forwarded-For': '6.6.6.6, 198.51.100.1' } }));
      const other = mustOpen(await attempt(url(b), { headers: { 'X-Forwarded-For': '6.6.6.6, 198.51.100.2' } }));
      mustRefuse(await attempt(url(b), { headers: { 'X-Forwarded-For': '1.1.1.1, 198.51.100.1' } }), 429);
      a.ws.close();
      other.ws.close();
    });
    await withBridge({ limits: { maxSessionsPerIp: 1 } }, async (b) => {
      const a = mustOpen(await attempt(url(b), { headers: { 'X-Forwarded-For': '198.51.100.1' } }));
      mustRefuse(await attempt(url(b), { headers: { 'X-Forwarded-For': '198.51.100.2' } }), 429);
      a.ws.close();
    });
  });
});

function mockPeerConnection(calls: string[]): RtcAnswerConnectionLike {
  return {
    onicecandidate: null,
    ondatachannel: null,
    localDescription: null,
    async setRemoteDescription(desc) {
      calls.push(`remote:${desc.sdp}`);
    },
    async createAnswer() {
      return { type: 'answer', sdp: 'mock-answer' };
    },
    async setLocalDescription() {
      /* noop */
    },
    async addIceCandidate() {
      /* noop */
    },
    close() {
      calls.push('pc.close');
    },
  };
}

describe('WebRTC signal-room join obeys the same target policy', () => {
  test('refused joins get an error frame + close 4403 and never create a peer connection', async () => {
    let created = 0;
    await withBridge(
      {
        blockInternalTargets: true,
        webrtc: {
          createPeerConnection: () => {
            created++;
            return mockPeerConnection([]);
          },
        },
      },
      async (b) => {
        for (const target of ['127.0.0.1:7777', '10.0.0.1:7777', '169.254.169.254:80', '2130706433:7777']) {
          const a = mustOpen(await attempt(base(b, 'signal=r1')));
          a.ws.send(JSON.stringify({ type: 'join', target }));
          const closed = await a.closed;
          assert.equal(closed.code, 4403, target);
          assert.match(a.texts.join(''), /"code":4403/);
        }
        assert.equal(created, 0);
        assert.equal(b.webrtcSessions().length, 0);
      },
    );
  });
  test('allowed join: endpoint is created after the (slow) lookup and frames sent meanwhile (offer) are replayed to it', async () => {
    const calls: string[] = [];
    const lookup = async (host: string): Promise<string[]> => {
      await new Promise((r) => setTimeout(r, 60));
      if (host === 'game.test') return ['203.0.113.50'];
      throw new Error('ENOTFOUND');
    };
    await withBridge(
      {
        allowTargets: 'game.test:7777',
        lookup,
        webrtc: { createPeerConnection: () => mockPeerConnection(calls) },
      },
      async (b) => {
        const a = mustOpen(await attempt(base(b, 'signal=r2')));
        a.ws.send(JSON.stringify({ type: 'join', target: 'game.test:7777' }));
        a.ws.send(JSON.stringify({ type: 'offer', sdp: 'offer-sdp' })); // races the policy check
        await waitFor('joined ack', () => a.texts.some((t) => t.includes('"joined"')));
        await waitFor('offer reached the peer connection', () => calls.includes('remote:offer-sdp'));
        await waitFor('answer', () => a.texts.some((t) => t.includes('"answer"')));
        assert.equal(b.webrtcSessions().length, 1);
        a.ws.close();
      },
    );
  });
  test('joins outside the allowlist are refused even when the host is public', async () => {
    await withBridge({ allowTargets: '203.0.113.7:7777', webrtc: { createPeerConnection: () => mockPeerConnection([]) } }, async (b) => {
      const a = mustOpen(await attempt(base(b, 'signal=r3')));
      a.ws.send(JSON.stringify({ type: 'join', target: '203.0.113.8:7777' }));
      assert.equal((await a.closed).code, 4403);
    });
  });
});

describe('HTTP surface', () => {
  test('a plain GET gets 426 (no upgrade)', async () => {
    await withBridge({}, async (b) => {
      const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port: b.port, path: '/' }, (r) => {
            let body = '';
            r.on('data', (c) => (body += c));
            r.on('end', () => resolve({ status: r.statusCode ?? 0, body }));
          })
          .on('error', reject);
      });
      assert.equal(res.status, 426);
    });
  });
  test('close() resolves promptly with a half-open handshake in flight', async () => {
    const b = await startBridge({ port: 0 });
    const net = await import('node:net');
    const sock = net.connect(b.port, '127.0.0.1');
    sock.on('error', () => undefined);
    await new Promise((r) => sock.once('connect', r));
    sock.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\n'); // never finished
    const t0 = Date.now();
    await b.close();
    assert.ok(Date.now() - t0 < 3000, `close took ${Date.now() - t0} ms`);
    sock.destroy();
  });
});

describe('built-in TLS (wss://)', () => {
  function makeCert(): { cert: Buffer; key: Buffer; dir: string } | null {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-tls-'));
    try {
      execFileSync(
        'openssl',
        ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'],
        { stdio: 'ignore' },
      );
      return { cert: fs.readFileSync(path.join(dir, 'c.pem')), key: fs.readFileSync(path.join(dir, 'k.pem')), dir };
    } catch {
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    }
  }

  test('wss:// relays datagrams; plaintext ws:// to the TLS port is refused', async (t) => {
    const pair = makeCert();
    if (pair === null) {
      t.skip('openssl not available');
      return;
    }
    const echo = await startUdpEcho();
    try {
      await withBridge({ tls: { cert: pair.cert, key: pair.key } }, async (b) => {
        assert.equal(b.tls, true);
        assert.match(b.wsUrl('127.0.0.1:1'), /^wss:\/\//);
        await assert.rejects(attempt(`ws://127.0.0.1:${b.port}/?target=127.0.0.1:${echo.port}`));
        await assert.rejects(attempt(`wss://127.0.0.1:${b.port}/?target=203.0.113.7:7777`), /self-signed|self signed|certificate/i, 'untrusted cert is rejected by default');
        const ok = mustOpen(await attempt(`wss://127.0.0.1:${b.port}/?target=127.0.0.1:${echo.port}`, { rejectUnauthorized: false }));
        ok.ws.send(Buffer.from([4, 2]));
        await waitFor('echo over wss', () => ok.binaries.length === 1);
        assert.deepEqual([...ok.binaries[0]], [4, 2]);
        ok.ws.close();
        await ok.closed;
      });
    } finally {
      echo.dispose();
      fs.rmSync(pair.dir, { recursive: true, force: true });
    }
  });
});
