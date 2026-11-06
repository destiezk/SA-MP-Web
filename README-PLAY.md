# SA-MP / open.mp in the browser: setup and play

An experimental SA-MP 0.3.7 / open.mp client on the OpenSA engine. **Not release-accepted:** the local development path and
individual scenarios have been verified (see "What is verified and what is not" below). You need your own copy of GTA San
Andreas and a compatible gateway between the browser and the UDP server. The repository contains no ready-made public service
or installer; for a hosted version, its operator provides the application and gateway addresses.

Details: [running](samp-web/docs/RUNNING.md) · [limitations](samp-web/docs/LIMITATIONS.md) ·
[status](samp-web/docs/STATUS.md) · [gateway](samp-web/docs/BRIDGE.md).

## What you need

- Chromium or Brave with WebGL (hardware acceleration recommended). The production path needs the File System Access API
  (`showDirectoryPicker`): it exists in Chrome and Edge, which also remember the folder between visits. **Brave has no such
  function by default**, so the client falls back to the browser's plain folder chooser: it will ask to "upload" the folder's files
  (nothing is uploaded, they are only read locally) and you pick the folder again on every visit. Firefox and Safari are not supported.
- Your own copy of GTA San Andreas. Game files are not distributed with the client.
  - *Development* (`npm run dev`, menu item **Run Extended SA [local only]**): the client takes prepared archives from
    `opensa-main/static/games/` via `npm run serve:static`.
  - *Production* (`npm run build:prod`, menu item **Run San Andreas [local only]**): the browser reads data directly from the
    install folder you choose; no network is needed for game data, and there is no cache of parsed data.
- Node.js and npm. Docker Desktop is needed only for the bundled local open.mp test server.
- A compatible WebSocket ⇄ UDP gateway: browsers cannot send UDP. The gateway may be run by an operator; it is not tied to a
  fixed port or to the player's computer.

## Local run from source

Each service in its own terminal; do not start ones that are already running. The `cd` and `docker` commands are given for this machine.

```sh
docker start omp-server                                   # optional: local open.mp server, 127.0.0.1:7777

cd "/Users/roman/Downloads/SA webasm/opensa-main"
npm run serve:static                                      # game data, port 3001
npm run dev                                               # web app, port 5173

cd "/Users/roman/Downloads/SA webasm/samp-web"
npm run bridge                                            # gateway, 127.0.0.1:8765
```

1. Open `http://localhost:5173`, choose **Run Extended SA [local only]**, and wait for the game data to load.
2. In the multiplayer panel: **Server address** (`IPv4:port`; a host name is not accepted) and **Nickname** (3-24 characters).
3. In **Connection settings**: the transport and **Bridge URL** (default `ws://127.0.0.1:8765`). An HTTPS page needs `wss://`.
4. **Connect**, then **SPAWN** if the server shows a spawn selection. For the local test server the address `127.0.0.1:7777`
   is the address from the gateway's point of view. For a public server use its address and follow the operator's rules.

**Production.** `npm run build:prod` and `npm run preview` in `opensa-main`; the menu keeps only **Run San Andreas [local only]**
→ **Choose game folder**. The release build has the connection panel (Server address, Nickname, Connection settings, Connect, chat);
enter the gateway address in **Connection settings → Bridge URL**. The F2 debugger is disabled entirely in release.

**Gateway: access and security.** A personal gateway (`npm run bridge`, `127.0.0.1:8765`) needs nothing enabled: it accepts
any server (`127.0.0.1:7777`, LAN, public), with no token and no limits. Restrictions are needed only by the operator of a public
gateway and are enabled through environment variables (`BRIDGE_ALLOW_TARGETS`, `BRIDGE_BLOCK_PRIVATE_TARGETS`, `BRIDGE_ALLOWED_ORIGINS`,
`BRIDGE_ACCESS_TOKEN`, `BRIDGE_MAX_SESSIONS*`, `BRIDGE_TLS_CERT/KEY`, etc.): the full list and values are in
[RUNNING.md](samp-web/docs/RUNNING.md) §5, details and Caddy/nginx configs in [BRIDGE.md](samp-web/docs/BRIDGE.md) §6. With a token, the operator
gives you an address like `wss://gw.example.com/?token=...` (the Bridge URL field).

If the connection fails, check the server address, the gateway and the Bridge URL; if loading hangs on the dev path, check `serve:static`.
Do not change the system volume for diagnostics.

## What is verified and what is not

Confirmed in the browser (Brave, dev path, local open.mp, 1-3 clients): a short drive with an MP5 passenger-shooter in a moving
car (one short straight coast; stability of a series is not proven); the server menu (RPC 76-78); vehicle body parts detaching;
connection through the UI (dev server with the release flag); ammo consumption of the spray can, fire extinguisher and flamethrower,
muzzle smoke and flash; aircraft propeller and landing gear; trains (boarding, derailment, exit, camera); the broken-headlight
corona via RPC 106 (there is no visible difference on screen). Public servers were checked selectively (Stunt Earth, UIF).

**Not verified:** folder selection through a real OS dialog, loading the world from it (time and size), connection and the menu in the built
`build:prod`, an operator's `wss://`, most public servers, steering-wheel turn and free aim when shooting from a car
(the gate was not run), train car coupling, aircraft smoke and fire, Firefox and Safari. The full list is in [LIMITATIONS.md](samp-web/docs/LIMITATIONS.md).

## Controls

| Keys | Action |
|---|---|
| W/A/S/D | movement / vehicle control |
| Mouse, right / left button | camera, aim / fire |
| Shift / Space | sprint / jump or handbrake |
| Enter | enter / exit a vehicle |
| Q / 2 | change weapon |
| T / Tab | chat / player list |
| F2 | local debugger (dev only; disabled in release) |

In an airplane and helicopter W/S are thrust, A/D roll, the up/down arrows pitch, Q/E yaw; G is the airplane landing gear.
Return focus from the chat to the game before driving and shooting.

## Current limitations

The client is not a full replacement for the original game; some combat effects and vehicle behavior are approximated and marked
as [JUDGEMENT]. The spray can, flamethrower, fire extinguisher and camera effects show visualization but have no damage, extinguishing
or photography. Thrown projectiles and dropped weapons have no confirmed wire path. Trains and airplanes are verified
partially. A successful local test does not imply compatibility with every server. State by subsystem:
[STATUS.md](samp-web/docs/STATUS.md).
