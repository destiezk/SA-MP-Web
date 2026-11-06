> Reference, checked 2026-11-05: technical M6 results (public-server blockers and their solutions, 512 ID_AUTH_KEY pairs, probe results as of 2026-10-18); RAKNET_NOTES/CONNECT_FLOW do not contain these results. Current state: [STATUS.md](STATUS.md) and [LIMITATIONS.md](LIMITATIONS.md); the probe reports are in [m6/](m6/).

# M6 — public-server compatibility (2026-10-18)

The stack joins REAL vanilla SA-MP public servers headless (Node, direct UDP). This
document records what the blockers were, how each was solved (with sources), and the
per-server probe results. Reports: `docs/m6/<host>_<port>.json`.

## The three blockers and their fixes

### 1. RakNet ID_AUTH_KEY challenges outside our table → the COMPLETE 512-pair table

Our original 256 challenge/response pairs cover only the **0.3.7-R1** section; vanilla
0.3.7-R2/R5 servers pick challenges from the **R2 section** — both probed servers failed
the handshake at exactly this step. The response is a **pure table lookup, not a hash**
(SHA-1 of the challenge does NOT reproduce it — tested). Fix: `src/raknet/tables.ts`
now carries the full 512 pairs (both sections).

- Source: RakSAMP `raknet/SAMP/samp_auth.cpp` `AuthKeyTable[512][2][128]` (a
  vanilla-client extraction; mirror: github.com/YashasSamaga/RakSAMP — the original
  repo is 451-taken). Verified: our previous 256 entries appear verbatim with matching
  responses; the two 256-entry sections are disjoint; all 512 sends/recvs unique.
- Knogle/RakNet's `SAMPRakNet.cpp` `AuthTable[UCHAR_MAX+1]` (the open.mp-compatible
  transport source) independently confirms the R1 256 (byte-indexed; server picks
  `AuthTable[rand].send`, validates `AuthTable[index].recv`).
- Wire form unchanged: `[12][len][recv bytes]` (40-char hex response).

### 2. RPC 130 reason 3 "bad mod" → the PlayerConnect "Modded" byte is 1 for real clients

With auth passing, vanilla 0.3.7-R2 servers denied us with **bad mod** at the
PlayerConnect RPC. The second field (`uint8_t Modded`, open.mp `Shared/NetCode/core.hpp`)
must be **1** — we wrote 0. Evidence: RakSAMP's vanilla-compatible client writes
`byteMod = 1` (client/src/netgame.cpp `Packet_ConnectionSucceeded`); live-proven:
the byte flip alone took a busy R2 server from instant denial to a full 12-second join
with 922 RPCs. open.mp carries the field but never gates on it — local behaviour
unchanged (all proofs re-run green).

### 3. Hostname queries + CP1251 strings

- Hostname queries were already fixed by the earlier session (`resolveIPv4` before the
  11-byte header — some public servers validate the echoed IP bytes); live-confirmed
  against `rp-crimegta.ru` and `s1.galaxy-rpg.online`.
- CP1251: `src/raknet/query.ts` decodes query strings via an embedded 128-entry
  CP1251 table (dependency-free); session-side latin1 strings are re-decoded in the
  probe (`TextDecoder('windows-1251')` — Node full-ICU). The Russian login dialog
  "{E1DFFF}Регистрация" renders correctly.

## Probe results (npm run probe:public -- <host> <port> [seconds])

| Server | Version | Outcome |
|---|---|---|
| 185.71.66.21:7777 "Absolute DM Play" | 0.3.7-R2, 39/1000 online | **FULL JOIN** — auth ok, PlayerConnect ok, classSelection; 922 RPCs / 12 s, 39 players streamed, 38 textdraws, 249 objects, login dialog (Регистрация) received, spawn cycled by the login gate (expected), clean disconnect. |
| rp-crimegta.ru:7777 "CrimeGTA Roleplay" | 0.3.7-R2, 1/992 | **FULL JOIN** (hostname-resolved) — classSelection reached, 1328 RPCs, 9 players, 196 objects; server disconnected us at the spawn request (their gate; no retry). |
| s1.galaxy-rpg.online:7777 "GalaxY I" | 0.3.7, 27/1000 | **BLOCKED: custom auth table** — challenge `1AE07BEB6ABB1E2A` (16 hex, table format) is in NONE of the public tables (RakSAMP 512 / open.mp-compatible 256). This is the samp-akm pattern (dotSILENT/samp-akm overwrites server auth keys precisely to keep out table-carrying fake clients while real vanilla clients still pass — the vanilla client carries a larger/unpublicized table or a generator). Out of scope by design (a deliberately bot-gated server); the failure now reports the exact unknown challenge string. |

## Extracting the vanilla client's full table (future work, if ever needed)

The user's legal `samp.dll` (PE x86, 2.2 MB) has Ghidra analysis evidence
(`rea analyze`, GHIDRA_INSTALL_DIR=/opt/homebrew/opt/ghidra/libexec). The auth strings
are not stored as plaintext nor single-byte-XOR/add obfuscated (scanned). The table is
presumably decoded at runtime — a memory dump of the running client (Windows) or a
deobfuscator hunt in the packed DLL would yield it. samp-akm's README also notes "the
newest RakSAMP source has the auth key generation code included since 2017, although
it's not compiled in the latest release" — no public mirror we could find carries the
generator (YashasSamaga + SyncroIT forks both ship the 512 table only).

## Usage notes

- `npm run probe:public -- <host> <port> [seconds] [--query-only] [--manual-class]`
  — one bounded join, JSON + summary under `docs/m6/`.
- The challenge string is included in auth failures (`unknown ID_AUTH_KEY challenge "<s>"`
  in `src/raknet/client.ts`) so custom-table servers are identifiable at a glance.
