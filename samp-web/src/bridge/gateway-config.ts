/**
 * Environment -> BridgeOptions for the CLI (`npm run bridge`), plus the
 * startup safety checks.  Pure (takes `env` and a file reader) so the whole
 * matrix is unit-tested without starting a server.
 *
 * EVERYTHING is opt-in: with no BRIDGE_* variable beyond port/host the gateway
 * relays to any valid target exactly as it always did (loopback and LAN
 * included), with no limits, no token, no Origin check.
 *
 * Variables (docs/BRIDGE.md §6):
 *   BRIDGE_PORT, BRIDGE_HOST                      listener
 *   BRIDGE_PUBLIC=1                               treat a loopback bind as public (behind a reverse proxy)
 *   BRIDGE_ALLOW_TARGETS=host:port,...            target allowlist
 *   BRIDGE_BLOCK_PRIVATE_TARGETS=1                refuse loopback/private/link-local targets (unless an IP/CIDR rule names them)
 *   BRIDGE_REQUIRE_ALLOWLIST=1                    refuse to start without BRIDGE_ALLOW_TARGETS
 *   BRIDGE_ALLOWED_ORIGINS=https://a,https://b    Origin allowlist (WebSocket upgrade)
 *   BRIDGE_ALLOW_MISSING_ORIGIN=1                 accept upgrades with no Origin header (non-browser clients)
 *   BRIDGE_ACCESS_TOKEN=secret                    shared secret (?token= or Sec-WebSocket-Protocol)
 *   BRIDGE_MAX_SESSIONS, BRIDGE_MAX_SESSIONS_PER_IP, BRIDGE_RATE_MAX, BRIDGE_RATE_WINDOW_MS
 *   BRIDGE_TRUST_PROXY=1                          key limits on the last X-Forwarded-For entry
 *   BRIDGE_TLS_CERT, BRIDGE_TLS_KEY               built-in TLS (PEM files) -> wss://
 *   BRIDGE_DISABLE_WEBRTC=1                       do not load node-datachannel (WS relay only)
 */
import fs from 'node:fs';
import {
  AccessConfigError,
  isLoopbackHost,
  parseAllowTargets,
  parseAllowedOrigins,
  type OriginPolicy,
  type TargetRule,
} from './access.js';
import type { BridgeOptions } from './server.js';

export type Env = Readonly<Record<string, string | undefined>>;

export interface GatewayConfig {
  host: string;
  port: number;
  /** Non-loopback bind, or BRIDGE_PUBLIC=1. */
  publicMode: boolean;
  options: Pick<BridgeOptions, 'publicMode' | 'blockInternalTargets' | 'allowMissingOrigin' | 'accessToken' | 'limits' | 'trustProxy' | 'tls'> & {
    allowTargets?: TargetRule[];
    allowedOrigins?: OriginPolicy;
  };
  disableWebrtc: boolean;
  /** Printed loudly at startup. */
  warnings: string[];
  /** One-line facts about the effective policy (never contains the token). */
  summary: string[];
}

function envBool(env: Env, name: string): boolean {
  const raw = env[name];
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off', ''].includes(v)) return false;
  throw new AccessConfigError(`${name}=${JSON.stringify(raw)} is not a boolean (use 1 or 0)`);
}

/** Non-negative integer; unset or blank -> undefined. */
function envInt(env: Env, name: string, max = Number.MAX_SAFE_INTEGER): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  if (!/^\d+$/.test(raw.trim())) throw new AccessConfigError(`${name}=${JSON.stringify(raw)} is not a non-negative integer`);
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n > max) throw new AccessConfigError(`${name}=${JSON.stringify(raw)} is out of range (0-${max})`);
  return n;
}

/** Set-but-blank is an error for security settings (an unset compose variable must not silently disable them). */
function envRequiredText(env: Env, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  if (raw.trim() === '') throw new AccessConfigError(`${name} is set but empty (unset it to disable, or give it a value)`);
  return raw;
}

export function buildGatewayConfig(env: Env, readFile: (path: string) => Buffer = (p) => fs.readFileSync(p)): GatewayConfig {
  const host = (env.BRIDGE_HOST ?? '127.0.0.1').trim();
  if (host === '') throw new AccessConfigError('BRIDGE_HOST is set but empty');
  const port = envInt(env, 'BRIDGE_PORT', 65535) ?? 8765;
  const publicMode = envBool(env, 'BRIDGE_PUBLIC') || !isLoopbackHost(host);
  const warnings: string[] = [];
  const summary: string[] = [];

  // --- target allowlist -----------------------------------------------------
  const allowSpec = envRequiredText(env, 'BRIDGE_ALLOW_TARGETS');
  const allow: TargetRule[] | undefined = allowSpec === undefined ? undefined : parseAllowTargets(allowSpec);
  if (envBool(env, 'BRIDGE_REQUIRE_ALLOWLIST') && allow === undefined) {
    throw new AccessConfigError('BRIDGE_REQUIRE_ALLOWLIST=1 but BRIDGE_ALLOW_TARGETS is not set - refusing to start');
  }
  const blockPrivate = envBool(env, 'BRIDGE_BLOCK_PRIVATE_TARGETS');
  const blockText = blockPrivate ? '; loopback/private/link-local only via explicit IP/CIDR rules' : '';
  if (allow !== undefined) {
    summary.push(`targets: allowlist of ${allow.length} rule(s)${blockText}`);
    if (allow.some((r) => r.host.kind === 'any' && r.port === '*')) {
      warnings.push('BRIDGE_ALLOW_TARGETS contains "*:*": every host and port is reachable through this gateway.');
    }
  } else {
    summary.push(`targets: any valid host:port${blockPrivate ? ' (loopback/private/link-local blocked)' : ''}`);
    if (publicMode) {
      // the one startup warning of the default configuration
      warnings.push(
        `gateway is reachable beyond loopback (${host}) and BRIDGE_ALLOW_TARGETS is not set: anyone who can connect can make it send UDP to ANY host:port. ` +
          `Fine for a private/trusted network; for a public gateway set BRIDGE_ALLOW_TARGETS (and BRIDGE_BLOCK_PRIVATE_TARGETS=1). See docs/BRIDGE.md section 6.`,
      );
    }
  }

  // --- origins ----------------------------------------------------------------
  const allowMissingOrigin = envBool(env, 'BRIDGE_ALLOW_MISSING_ORIGIN');
  const originSpec = envRequiredText(env, 'BRIDGE_ALLOWED_ORIGINS');
  let allowedOrigins: OriginPolicy | undefined;
  if (originSpec !== undefined) {
    allowedOrigins = parseAllowedOrigins(originSpec, { publicMode, allowMissing: allowMissingOrigin });
    summary.push(
      allowedOrigins.any
        ? 'origins: any (BRIDGE_ALLOWED_ORIGINS=*)'
        : `origins: ${[...allowedOrigins.origins].join(', ')}${allowMissingOrigin ? ' (+ requests without Origin)' : ''}`,
    );
  } else {
    summary.push('origins: unchecked');
  }

  // --- token ----------------------------------------------------------------
  const accessToken = envRequiredText(env, 'BRIDGE_ACCESS_TOKEN');
  if (accessToken !== undefined) {
    summary.push('token: required (?token= or Sec-WebSocket-Protocol bridge-token.*)');
    if (accessToken.length < 16) warnings.push('BRIDGE_ACCESS_TOKEN is shorter than 16 characters; use e.g. `openssl rand -hex 24`.');
  } else {
    summary.push('token: not required');
  }

  // --- limits -----------------------------------------------------------------
  const maxSessions = envInt(env, 'BRIDGE_MAX_SESSIONS');
  const maxSessionsPerIp = envInt(env, 'BRIDGE_MAX_SESSIONS_PER_IP');
  const rateMax = envInt(env, 'BRIDGE_RATE_MAX');
  const rateWindowMs = envInt(env, 'BRIDGE_RATE_WINDOW_MS');
  if (rateWindowMs !== undefined && rateWindowMs < 1) throw new AccessConfigError('BRIDGE_RATE_WINDOW_MS must be >= 1');
  const limits: NonNullable<BridgeOptions['limits']> = { maxSessions, maxSessionsPerIp, rateMax, rateWindowMs };
  const fmt = (n: number | undefined) => (n === undefined || n === 0 ? 'unlimited' : String(n));
  summary.push(
    `limits: ${fmt(limits.maxSessions)} total, ${fmt(limits.maxSessionsPerIp)} per IP, ` +
      `${fmt(limits.rateMax)} new sessions per ${limits.rateWindowMs ?? 60_000} ms per IP`,
  );

  // --- proxy / TLS ----------------------------------------------------------
  const trustProxy = envBool(env, 'BRIDGE_TRUST_PROXY');
  if (trustProxy && !isLoopbackHost(host)) {
    warnings.push(
      'BRIDGE_TRUST_PROXY=1 with a non-loopback bind: anyone who can reach the port directly can spoof X-Forwarded-For and dodge the per-IP limits. Bind to 127.0.0.1 behind the proxy or firewall the port.',
    );
  }
  const certPath = envRequiredText(env, 'BRIDGE_TLS_CERT');
  const keyPath = envRequiredText(env, 'BRIDGE_TLS_KEY');
  if ((certPath === undefined) !== (keyPath === undefined)) {
    throw new AccessConfigError('BRIDGE_TLS_CERT and BRIDGE_TLS_KEY must be set together');
  }
  let tls: BridgeOptions['tls'];
  if (certPath !== undefined && keyPath !== undefined) {
    try {
      tls = { cert: readFile(certPath), key: readFile(keyPath) };
    } catch (err) {
      throw new AccessConfigError(`cannot read TLS files: ${(err as Error).message}`);
    }
    summary.push('transport: wss:// (built-in TLS)');
  } else {
    summary.push(trustProxy ? 'transport: ws:// behind a TLS-terminating reverse proxy' : 'transport: ws:// (plaintext)');
  }

  const disableWebrtc = envBool(env, 'BRIDGE_DISABLE_WEBRTC');

  return {
    host,
    port,
    publicMode,
    options: {
      publicMode,
      blockInternalTargets: blockPrivate,
      allowTargets: allow,
      allowedOrigins,
      allowMissingOrigin,
      accessToken,
      limits,
      trustProxy,
      tls,
    },
    disableWebrtc,
    warnings,
    summary,
  };
}
