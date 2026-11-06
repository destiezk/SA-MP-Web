#!/usr/bin/env python3
"""Read-only geometry evidence for the plane gear-rest design (2026-10-30).

Run: python3 -I plane-gear-geometry.py   (any cwd). Never executes the game; reads
gta3.img (rustler.dff, quad.dff) and handling.cfg as BYTES/TEXT, in place.

Output sections (written to plane-gear-geometry.txt next to this script):
 1. DFF frames (root-relative) of the wheel_*_dummy hubs + the shared `wheel` atomic's
    vertex bounding sphere (the radius the client physics wheels get, three.js rule:
    centre = vertex average, radius = max distance from centre).
 2. The embedded collision model of the same DFFs (RenderWare 0x253f2fa plugin in the
    clump extension): bounds, spheres, boxes -> the hull bottom the body grounds on.
 3. handling.cfg indexed columns of the RUSTLER / QUADBIKE rows (suspension group).
 4. The rest-pose arithmetic at the measured plane-gate rest (origin z 11.0647,
    ground 9.85): client ray reach vs hull bottom vs native suspension-line end.
"""
import hashlib, os, struct

WS = '/Users/roman/Downloads/SA webasm'
GD = f'{WS}/GTA San Andreas'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'plane-gear-geometry.txt')
log = []


def P(*a):
    s = ' '.join(str(x) for x in a)
    print(s)
    log.append(s)


# ---------------------------------------------------------------- IMG (read-only)
f = open(f'{GD}/models/gta3.img', 'rb')
assert f.read(4) == b'VER2'
n = struct.unpack('<I', f.read(4))[0]
ents = {}
for _ in range(n):
    o, a, b_, nm = struct.unpack('<IHH24s', f.read(32))
    ents[nm.split(b'\0')[0].decode().lower()] = (o * 2048, (b_ or a) * 2048)


def read_entry(name):
    o, sz = ents[name.lower()]
    f.seek(o)
    return f.read(sz)


# ---------------------------------------------------------------- DFF parsing
def chunks(buf, p, end):
    while p + 12 <= end:
        t, s, v = struct.unpack_from('<III', buf, p)
        yield t, p + 12, s, v
        p += 12 + s


ATOMIC, CLUMP, FRAME_LIST, GEOM_LIST, GEOM, STRUCT, EXT = 0x14, 0x10, 0x0E, 0x1A, 0x0F, 0x01, 0x03
FRAME_NAME, COLLISION = 0x253F2FE, 0x253F2FA


def parse_dff(buf):
    """-> frames [(name, parent, (x,y,z) local)], atomics [(frameIdx, geomIdx)], geoms [verts]"""
    frames, atomics, geoms = [], [], []

    def walk_frames(p, size):
        names, mats = [], []
        it = list(chunks(buf, p, p + size))
        st = it[0]
        nf = struct.unpack_from('<I', buf, st[1])[0]
        q = st[1] + 4
        for _ in range(nf):
            m = struct.unpack_from('<12f', buf, q)
            par = struct.unpack_from('<i', buf, q + 48)[0]
            mats.append((m[9], m[10], m[11], par))
            q += 56
        for c in it[1:]:
            if c[0] == EXT:
                nm = ''
                for t, pp, sz, _v in chunks(buf, c[1], c[1] + c[2]):
                    if t == FRAME_NAME:
                        nm = buf[pp:pp + sz].split(b'\0')[0].decode('latin1')
                names.append(nm)
        for i in range(nf):
            frames.append((names[i] if i < len(names) else '', mats[i][3], mats[i][:3]))

    def walk_geom(p, size):
        it = list(chunks(buf, p, p + size))
        st = it[0]
        q = st[1]
        flags, ntri, nv, nm = struct.unpack_from('<IIII', buf, q)
        q += 16
        if st[3] < 0x34000:
            q += 12
        if flags & 0x01000000:
            return
        if flags & 0x8:
            q += nv * 4
        if flags & 0x4 or flags & 0x80:
            ntex = (flags >> 16) & 0xFF or 1
            q += nv * 8 * ntex
        q += ntri * 8
        q += 16
        hasv, hasn = struct.unpack_from('<II', buf, q)
        q += 8
        if hasv:
            geoms.append(struct.unpack_from(f'<{nv * 3}f', buf, q))

    for t, p, s, v in chunks(buf, 0, len(buf)):
        if t != CLUMP:
            continue
        for t2, p2, s2, v2 in chunks(buf, p, p + s):
            if t2 == FRAME_LIST:
                walk_frames(p2, s2)
            elif t2 == ATOMIC:
                for t3, p3, s3, _v3 in chunks(buf, p2, p2 + s2):
                    if t3 == STRUCT:
                        fi, gi = struct.unpack_from('<II', buf, p3)
                        atomics.append((fi, gi))
            elif t2 == GEOM_LIST:
                for t3, p3, s3, _v3 in chunks(buf, p2, p2 + s2):
                    if t3 == GEOM:
                        walk_geom(p3, s3)
    return frames, atomics, geoms


def world_pos(frames, i):
    """Compose the parent chain (same rule as the client worldMatrix / native
    GetWheelPosn(local=false) used for VEHICLE_TYPE_PLANE)."""
    x, y, z = frames[i][2]
    par = frames[i][1]
    while par >= 0 and par != i:
        px, py, pz = frames[par][2]
        x, y, z = x + px, y + py, z + pz
        par = frames[par][1]
    return x, y, z


def wheel_radius(geoms, gi):
    """three.js BufferGeometry.computeBoundingSphere: centre = vertex average,
    radius = max distance from centre (the client's physics wheel radius source)."""
    vs = geoms[gi]
    n = len(vs) // 3
    cx = sum(vs[0::3]) / n
    cy = sum(vs[1::3]) / n
    cz = sum(vs[2::3]) / n
    r = max(((vs[i] - cx) ** 2 + (vs[i + 1] - cy) ** 2 + (vs[i + 2] - cz) ** 2) ** 0.5 for i in range(0, len(vs), 3))
    return (cx, cy, cz), r


# ---------------------------------------------------------------- COL parsing
def parse_col(buf):
    """One embedded COL2/COL3 model (same layout as packages/renderware col.ts)."""
    fourcc = buf[0:4].decode('latin1')
    size = struct.unpack_from('<I', buf, 4)[0]
    body = buf[8:8 + size]
    name = body[0:22].split(b'\0')[0].decode('latin1')
    o = 24
    mn = struct.unpack_from('<3f', body, o)
    mx = struct.unpack_from('<3f', body, o + 12)
    ctr = struct.unpack_from('<3f', body, o + 24)
    rad = struct.unpack_from('<f', body, o + 36)[0]
    o += 40
    nsph, nbox = struct.unpack_from('<HH', body, o)
    nface = struct.unpack_from('<I', body, o + 4)[0]
    off_sph, off_box = struct.unpack_from('<II', body, o + 16)
    spheres = []
    for i in range(nsph):
        q = off_sph - 4 + i * 24
        c = struct.unpack_from('<3f', body, q)
        r = struct.unpack_from('<f', body, q + 12)[0]
        spheres.append((c, r))
    boxes = []
    for i in range(nbox):
        q = off_box - 4 + i * 28
        bmn = struct.unpack_from('<3f', body, q)
        bmx = struct.unpack_from('<3f', body, q + 12)
        boxes.append((bmn, bmx))
    return {'fourcc': fourcc, 'name': name, 'min': mn, 'max': mx, 'center': ctr, 'radius': rad,
            'spheres': spheres, 'boxes': boxes, 'nfaces': nface}


def dff_col(buf):
    col = None
    for t, p, s, v in chunks(buf, 0, len(buf)):
        if t != CLUMP:
            continue
        for t2, p2, s2, _v2 in chunks(buf, p, p + s):
            if t2 != EXT:
                continue
            for t3, p3, s3, _v3 in chunks(buf, p2, p2 + s2):
                if t3 == COLLISION:
                    col = parse_col(buf[p3:p3 + s3])
    return col


def hull_bottom(col):
    """Lowest collision surface z (body space): spheres bottom, boxes bottom."""
    z = float('inf')
    what = None
    for c, r in col['spheres']:
        if c[2] - r < z:
            z, what = c[2] - r, f'sphere c=({c[0]:.3f},{c[1]:.3f},{c[2]:.3f}) r={r:.3f}'
    for bmn, bmx in col['boxes']:
        if bmn[2] < z:
            z, what = bmn[2], f'box min=({bmn[0]:.3f},{bmn[1]:.3f},{bmn[2]:.3f}) max=({bmx[0]:.3f},{bmx[1]:.3f},{bmx[2]:.3f})'
    return z, what


# ---------------------------------------------------------------- 1 + 2: DFFs
P('gta3.img sha256 (whole file, read-only):')
import hashlib
h = hashlib.sha256()
with open(f'{GD}/models/gta3.img', 'rb') as hf:
    for blk in iter(lambda: hf.read(1 << 20), b''):
        h.update(blk)
P(' ', h.hexdigest())

REST_CLIENT = 0.15      # physics-world.ts SUSPENSION_REST (connection raise + rest length)
RUSTLER_UPPER, RUSTLER_LOWER = 0.50, -0.20  # handling.cfg RUSTLER row (verified in section 3)
GROUND = 9.85           # measured: settled hull bottom (see section 4)
ORIGIN_Z = 11.064743995666504  # /tmp/plane-gate-run2/proof.json settled position z

results = {}
for dffname, label in (('rustler.dff', 'RUSTLER 476'), ('quad.dff', 'QUAD 471')):
    buf = read_entry(dffname)
    P(f'\n== {dfffile_label(dffname, label)} ==') if False else P(f'\n== {dffname} ({label}) sha256 {hashlib.sha256(buf).hexdigest()[:16]}... ==')
    frames, atomics, geoms = parse_dff(buf)
    P(f' frames={len(frames)} atomics={len(atomics)} geometries={len(geoms)}')
    for i, (nm, _par, _pos) in enumerate(frames):
        if nm.startswith('wheel_') and nm.endswith('_dummy'):
            w = world_pos(frames, i)
            P(f'   {nm:16s} root-relative=({w[0]:.3f}, {w[1]:.3f}, {w[2]:.3f})')
    # shared `wheel` atomic (frame named exactly `wheel`), like buildWheels WHEEL_FRAME
    for fi, gi in atomics:
        nm = frames[fi][0].lower() if fi < len(frames) else ''
        if nm == 'wheel' and gi < len(geoms):
            (cx, cy, cz), r = wheel_radius(geoms, gi)
            P(f'   shared wheel atomic: geometry {gi}, verts bbox centre=({cx:.3f},{cy:.3f},{cz:.3f}) boundingRadius={r:.4f}')
    col = dff_col(buf)
    if col:
        P(f"   collision '{col['name']}' {col['fourcc']}: bounds min=({col['min'][0]:.3f},{col['min'][1]:.3f},{col['min'][2]:.3f})"
          f" max=({col['max'][0]:.3f},{col['max'][1]:.3f},{col['max'][2]:.3f}) radius={col['radius']:.3f}")
        P(f"   spheres={len(col['spheres'])} boxes={len(col['boxes'])} faces={col['nfaces']}")
        for c, r in sorted(col['spheres'], key=lambda s: s[0][2] - s[1])[:4]:
            P(f'     lowest spheres: centre=({c[0]:.3f},{c[1]:.3f},{c[2]:.3f}) r={r:.3f} bottom_z={c[2] - r:.3f}')
        for bmn, bmx in sorted(col['boxes'], key=lambda b: b[0][2])[:3]:
            P(f'     lowest boxes: min=({bmn[0]:.3f},{bmn[1]:.3f},{bmn[2]:.3f}) max=({bmx[0]:.3f},{bmx[1]:.3f},{bmx[2]:.3f})')
        zb, what = hull_bottom(col)
        P(f'   HULL BOTTOM z = {zb:.3f}  ({what})')
        results[dffname] = (frames, geoms, atomics, col, zb)

# ---------------------------------------------------------------- 3: handling rows
P('\n== handling.cfg rows (indexed columns, 0-based) ==')
for want in ('RUSTLER', 'QUADBIKE'):
    for ln in open(f'{GD}/data/handling.cfg', encoding='latin1'):
        cols = ln.split()
        if cols and cols[0] == want:
            P(f' {want}:')
            for i, c in enumerate(cols):
                P(f'   [{i:2d}] {c}')
            break

# ---------------------------------------------------------------- 4: arithmetic
P('\n== rest-pose arithmetic (client ray vs hull vs native line) ==')
P(f' gate rest: body origin z = {ORIGIN_Z:.4f}, true ground z = {GROUND} (hull bottom touches it: '
  f'{ORIGIN_Z:.4f} + rustler hull bottom z)')
rust = results.get('rustler.dff')
if rust:
    frames, geoms, atomics, col, zb = rust
    P(f' rustler hull bottom z = {zb:.3f} -> origin + {zb:.3f} = {ORIGIN_Z + zb:.4f}  (measured ground {GROUND})')
    # client wheel radius: geometry bounding radius * wheelScale (0.6 front / 0.3 rear) * 1.25 WHEEL_SCALE_BOOST
    wheel_geom_r = None
    for fi, gi in atomics:
        if frames[fi][0].lower() == 'wheel' and gi < len(geoms):
            wheel_geom_r = wheel_radius(geoms, gi)[1]
    P(f' wheel geometry bounding radius = {wheel_geom_r:.4f}; client physics radius = r * scale * 1.25'
      f' (front scale 0.6 -> {wheel_geom_r * 0.6 * 1.25:.4f}, rear scale 0.3 -> {wheel_geom_r * 0.3 * 1.25:.4f})')
    P(f' client ray: connection z = dummy + {REST_CLIENT}, direction -Z, reaches dummy + {REST_CLIENT} - {REST_CLIENT} - radius = dummy - radius')
    P(' per wheel dummy:')
    for i, (nm, _par, _pos) in enumerate(frames):
        if nm.startswith('wheel_') and nm.endswith('_dummy'):
            w = world_pos(frames, i)
            rear = nm[6] != 'f'
            r_client = wheel_geom_r * (0.3 if rear else 0.6) * 1.25
            r_native = 0.15 if rear else 0.3  # vehicles.ide wheel size 0.6 front / 0.3 rear, native radius = size/2
            ray_bottom = w[2] - r_client
            nat_end = w[2] + RUSTLER_LOWER - r_native
            P(f'   {nm:16s} z={w[2]:+.3f}  client ray bottom z={ray_bottom:+.3f} '
              f'(world {ORIGIN_Z + ray_bottom:.3f}, {"HITS" if ray_bottom <= zb else "SHORT of"} hull bottom {zb:+.3f})'
              f'   native line end z={nat_end:+.3f} ({nat_end - zb:+.3f} vs hull bottom)')
    P(f' native rest pose (SetupSuspensionLines): heightAboveRoad = (1 - 1/(force*4))*(upper-lower) + radius - (dummy+upper);'
      f' force=2.0 upper=0.50 lower=-0.20:')
    P(f'   (1 - 1/8)*(0.70) = {0.875 * 0.7:.4f} spring compression allowance')
    for i, (nm, _par, _pos) in enumerate(frames):
        if nm.startswith('wheel_') and nm.endswith('_dummy'):
            w = world_pos(frames, i)
            front = nm[6] == 'f'
            r_native = 0.3 if front else 0.15
            h_ar = 0.875 * 0.7 + r_native - (w[2] + RUSTLER_UPPER)
            P(f'   {nm:16s} {"front" if front else "rear "} size={"0.6" if front else "0.3"}: hAR={h_ar:+.4f}'
              f' -> road at body z = dummy+upper-hAR = {w[2] + RUSTLER_UPPER - h_ar:+.4f} (origin {ORIGIN_Z + w[2] + RUSTLER_UPPER - h_ar:.3f})')
quad = results.get('quad.dff')
if quad:
    _frames, _geoms, _atomics, _col, qzb = quad
    P(f'\n quad: hull bottom z = {qzb:.3f}; wheel dummies z -0.125 (see frames above);'
      f' native QUADBIKE suspension force 0.8 damp 0.10 upper 0.15 lower -0.15 (spring span 0.30)')
    P(f' client quad today: connection = dummy + {REST_CLIENT}, rest {REST_CLIENT} -> ray bottom = dummy - radius_client;'
      f' static spring compression ~ g/(4*stiffness) = {9.81 / 480:.4f} m (mass-normalised) -> droop margin ≈ radius + compression')

open(OUT, 'w').write('\n'.join(log) + '\n')
P(f'\nwritten: {OUT}')
