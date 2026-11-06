#!/usr/bin/env python3
"""Read-only evidence for the trailer-hitch + airfield slice (2026-10-30).

Run: python3 -I hitch-and-runway.py   (any cwd). Never executes the game; reads gta_sa.exe, gta3.img, vehicles.ide
and the map IPL as BYTES/TEXT.

Output sections (written to hitch-and-runway.txt next to this script):
 1. exe: the vehicle dummy name table (ms_vehicleDescs rows, 12-byte {char* name, int id, int flags}) -> which frame name
    carries DUMMY_TRAILER_ATTACH (id 9) and the CAR_MISC_A tow-bar frame.
 2. DFF frame names + local positions of every cab / trailer model (gta3.img), so the hitch geometry is measured.
 3. DFF vertex bounds (z-up, model space) of the LS airport runway tiles + their IPL placements -> a world-space
    runway rectangle, and the same for Las Venturas.
"""
import hashlib, os, re, struct, sys

WS = '/Users/roman/Downloads/SA webasm'
GD = f'{WS}/GTA San Andreas'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'hitch-and-runway.txt')
log = []


def P(*a):
    s = ' '.join(str(x) for x in a)
    print(s)
    log.append(s)


# ---------------------------------------------------------------- 1. exe name table
exe = open(f'{GD}/gta_sa.exe', 'rb').read()
P('gta_sa.exe sha256', hashlib.sha256(exe).hexdigest())
pe = struct.unpack_from('<I', exe, 0x3c)[0]
nsec = struct.unpack_from('<H', exe, pe + 6)[0]
opt = struct.unpack_from('<H', exe, pe + 20)[0]
base = struct.unpack_from('<I', exe, pe + 24 + 28)[0]
secs, p = [], pe + 24 + opt
for _ in range(nsec):
    vsz, va, rsz, raw = struct.unpack_from('<IIII', exe, p + 8)
    secs.append((base + va, vsz, raw, rsz))
    p += 40


def off(va):
    for sva, vsz, raw, rsz in secs:
        if sva <= va < sva + max(vsz, rsz):
            return raw + va - sva
    raise ValueError(hex(va))


def cstr(va):
    o = off(va)
    return exe[o:exe.index(b'\0', o)].decode('latin1')


P('\n== 1. vehicle dummy/frame name tables (exe ms_vehicleDescs @0x8A7740, 12 entries; rows {name*, id, flags} stride 12) ==')
for i in range(12):
    ptr = struct.unpack_from('<I', exe, off(0x8A7740 + 4 * i))[0]
    rows, q = [], ptr
    while True:
        try:
            np_, idv, fl = struct.unpack_from('<Iii', exe, off(q))
            nm = cstr(np_) if np_ else None
        except Exception:
            break
        if nm is None or not nm.isprintable() or len(rows) > 90:
            break
        rows.append((nm, idv, fl))
        q += 12
    P(f' desc[{i}] @0x{ptr:X}: {len(rows)} rows')
# the dummy (DUMMY_*) name table is the one holding 'hookup' (id 9 = DUMMY_TRAILER_ATTACH): find every row naming it
for m in re.finditer(re.escape(struct.pack('<I', 0x85C3F0)), exe):
    for sva, vsz, raw, rsz in secs:
        if raw <= m.start() < raw + rsz and sva > 0x8A0000:
            v = sva + m.start() - raw
            idv, fl = struct.unpack_from('<ii', exe, m.start() + 4)
            P(f' row @0x{v:X}: name "{cstr(0x85C3F0)}" id={idv} flags={fl}')
P(' strings: "hookup"@0x85C3F0  "misc_a"@0x85C484  "misc_b"@0x85C47C  (DUMMY_TRAILER_ATTACH = 9 per gta-reversed VehicleModelInfo.h:39)')

# ---------------------------------------------------------------- IMG
img = open(f'{GD}/models/gta3.img', 'rb').read(0)  # lazy: read directory only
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


def parse_dff(buf):
    """-> frames [(name, parent, (x,y,z))], geometries [verts]"""
    frames, geoms = [], []

    def walk_frames(p, size):
        names, mats = [], []
        # FrameList: Struct then one Extension per frame
        it = list(chunks(buf, p, p + size))
        st = it[0]
        nf = struct.unpack_from('<I', buf, st[1])[0]
        q = st[1] + 4
        for _ in range(nf):
            m = struct.unpack_from('<12f', buf, q)
            par = struct.unpack_from('<i', buf, q + 48)[0]
            mats.append((m[9], m[10], m[11], par))
            q += 56
        ext = [c for c in it[1:] if c[0] == 3]
        for c in ext:
            nm = ''
            for t, pp, sz, _v in chunks(buf, c[1], c[1] + c[2]):
                if t == 0x253F2FE:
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
        if flags & 0x01000000:  # native
            return
        if flags & 0x8:
            q += nv * 4
        if flags & 0x4 or flags & 0x80:
            ntex = (flags >> 16) & 0xFF or 1
            q += nv * 8 * ntex
        q += ntri * 8
        # morph target 0
        q += 16
        hasv, hasn = struct.unpack_from('<II', buf, q)
        q += 8
        if hasv:
            geoms.append(struct.unpack_from(f'<{nv * 3}f', buf, q))

    for t, p, s, v in chunks(buf, 0, len(buf)):
        if t != 0x10:
            continue
        for t2, p2, s2, v2 in chunks(buf, p, p + s):
            if t2 == 0x0E:
                walk_frames(p2, s2)
            elif t2 == 0x1A:
                for t3, p3, s3, v3 in chunks(buf, p2, p2 + s2):
                    if t3 == 0x0F:
                        walk_geom(p3, s3)
    return frames, geoms


def bounds(vs):
    xs, ys, zs = vs[0::3], vs[1::3], vs[2::3]
    return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))


P('\n== 2. DFF frames of tow-bar cabs and trailers (gta3.img; positions are LOCAL to the parent frame, metres) ==')
ide = open(f'{GD}/data/vehicles.ide', encoding='latin1').read()
want = {403: 'cab', 514: 'cab', 515: 'cab', 525: 'towtruck', 531: 'tractor', 435: 'trailer', 450: 'trailer', 584: 'trailer',
        591: 'trailer', 610: 'farmtr1', 611: 'utiltr1', 405: 'plain car (sentinel)', 552: 'utility (misc_a with utiltr1)',
        485: 'baggage', 583: 'tug', 606: 'bagboxa', 607: 'bagboxb', 608: 'tugstair'}
for mid, role in want.items():
    m = re.search(rf'^{mid},\s*(\w+),', ide, re.M)
    dff = m.group(1) + '.dff'
    fr, gs = parse_dff(read_entry(dff))
    P(f' model {mid} {dff} [{role}] frames={len(fr)}')
    for i, (nm, par, pos) in enumerate(fr):
        if nm in ('misc_a', 'misc_b', 'hookup', 'chassis', 'chassis_dummy', 'ped_frontseat') or nm.startswith('wheel_') and nm.endswith('dummy'):
            P(f'   [{i}] {nm:16s} parent={par} local=({pos[0]:.3f}, {pos[1]:.3f}, {pos[2]:.3f})')
    if gs:
        allv = [c for g in gs for c in g]
        lo, hi = bounds(allv)
        P(f'   vertex bounds (all geometries) min=({lo[0]:.2f},{lo[1]:.2f},{lo[2]:.2f}) max=({hi[0]:.2f},{hi[1]:.2f},{hi[2]:.2f})')

# ---------------------------------------------------------------- 3. runways
P('\n== 3. runways: IPL placements + DFF bounds ==')


def ide_ids(path):
    out = {}
    for ln in open(path, encoding='latin1'):
        pr = [x.strip() for x in ln.split(',')]
        if len(pr) >= 4 and pr[0].isdigit():
            out[int(pr[0])] = pr[1]
    return out


def tiles(ipl, ide_path, pattern):
    names = ide_ids(ide_path)
    res = []
    for ln in open(ipl, encoding='latin1'):
        pr = [x.strip() for x in ln.split(',')]
        if len(pr) >= 11 and pr[0].isdigit() and int(pr[0]) in names and re.search(pattern, names[int(pr[0])], re.I):
            res.append((names[int(pr[0])], [float(x) for x in pr[3:6]], [float(x) for x in pr[6:10]]))
    return res


def world_bounds(tiles_):
    boxes = []
    for nm, pos, q in tiles_:
        fr, gs = parse_dff(read_entry(nm + '.dff'))
        if not gs:
            P(f'   {nm}: no geometry'); continue
        allv = [c for g in gs for c in g]
        lo, hi = bounds(allv)
        assert abs(q[0]) < 1e-6 and abs(q[1]) < 1e-6 and abs(q[2]) < 1e-6, 'rotated tile: extend the script'
        wlo = (lo[0] + pos[0], lo[1] + pos[1], lo[2] + pos[2])
        whi = (hi[0] + pos[0], hi[1] + pos[1], hi[2] + pos[2])
        boxes.append((nm, wlo, whi))
        P(f'   {nm:18s} at ({pos[0]:.1f},{pos[1]:.1f},{pos[2]:.1f}) world x[{wlo[0]:.1f},{whi[0]:.1f}] y[{wlo[1]:.1f},{whi[1]:.1f}] z[{wlo[2]:.2f},{whi[2]:.2f}]')
    return boxes


P(' Los Santos airport (LAs.ipl, names lasrnway*):')
world_bounds(tiles(f'{GD}/data/maps/LA/LAs.ipl', f'{GD}/data/maps/LA/LAs.ide', r'^lasrnway'))
P(' Las Venturas airport (vegasS.ipl, names vgsSairportland*):')
world_bounds(tiles(f'{GD}/data/maps/vegas/vegasS.ipl', f'{GD}/data/maps/vegas/VegasS.ide', r'^vgsSairportland(0[1-9]|1[0-4])$'))

open(OUT, 'w').write('\n'.join(log) + '\n')
