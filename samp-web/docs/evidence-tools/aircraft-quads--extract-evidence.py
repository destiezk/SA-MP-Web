#!/usr/bin/env python3
"""Read-only evidence extractor for the aircraft/quad/trailer report (2026-10-30).

Reads the user's gta_sa.exe (HOODLUM unpacked v1.0, image base 0x400000) as BYTES and
disassembles it with `objdump -d -M intel` (never executes it); reads handling.cfg /
vehicles.ide / anim.img / gta3.img read-only. Writes the exe-*.txt / data-*.txt files
next to this script. Naming comes from gta-reversed-master (RH_Scoped*Install(Name, 0xVA)
and StaticRef<T>(0xVA)). Run: python3 -I extract-evidence.py  (from any directory).
"""
import hashlib, json, os, re, struct, subprocess, sys

WS = '/Users/roman/Downloads/SA webasm'
EXE = f'{WS}/GTA San Andreas/gta_sa.exe'
GD = f'{WS}/GTA San Andreas'
OUT = os.path.dirname(os.path.abspath(__file__))
REV = f'{WS}/gta-reversed-master/source'

data = open(EXE, 'rb').read()
pe = struct.unpack_from('<I', data, 0x3c)[0]
nsec = struct.unpack_from('<H', data, pe + 6)[0]
opt = struct.unpack_from('<H', data, pe + 20)[0]
base = struct.unpack_from('<I', data, pe + 24 + 28)[0]
secs = []
p = pe + 24 + opt
for i in range(nsec):
    nm = data[p:p + 8].rstrip(b'\0').decode()
    vsz, va, rsz, raw = struct.unpack_from('<IIII', data, p + 8)
    secs.append((nm, base + va, vsz, raw, rsz))
    p += 40


def off(va):
    for n, sva, vsz, raw, rsz in secs:
        if sva <= va < sva + max(vsz, rsz):
            return raw + va - sva
    raise ValueError(hex(va))


def rb(va, n):
    o = off(va)
    return data[o:o + n]


def f32(va):
    return struct.unpack('<f', rb(va, 4))[0]


def f64(va):
    return struct.unpack('<d', rb(va, 8))[0]


names, statics = {}, {}
pat = re.compile(r'RH_Scoped\w*Install\(\s*([\w:<>,\s]+?)\s*,\s*(0x[0-9A-Fa-f]+)')
cls = re.compile(r'RH_ScopedClass\(\s*(\w+)|RH_ScopedVirtualClass\(\s*(\w+)|RH_ScopedNamespaceName\(\s*"?(\w+)')
sref = re.compile(r'(\w+)\s*=\s*StaticRef<[^>]*>\(\s*(0x[0-9A-Fa-f]+)')
for dp, _, fn in os.walk(REV):
    for f in fn:
        if not f.endswith(('.cpp', '.h')):
            continue
        cur = ''
        for line in open(os.path.join(dp, f), errors='ignore'):
            m = cls.search(line)
            if m:
                cur = [g for g in m.groups() if g][0]
            m = pat.search(line)
            if m:
                names.setdefault(int(m.group(2), 16), f'{cur}::{m.group(1).strip()}' if cur else m.group(1).strip())
            for m in sref.finditer(line):
                statics.setdefault(int(m.group(2), 16), m.group(1))


def listing(start, stop):
    out = subprocess.run(['objdump', '-d', '-M', 'intel', '--no-show-raw-insn', f'--start-address={start:#x}',
                          f'--stop-address={stop:#x}', EXE], capture_output=True, text=True, check=True).stdout
    lines = [l for l in out.splitlines() if re.match(r'\s+[0-9a-f]+:', l)]
    res, consts = [], {}
    for l in lines:
        note = ''
        m = re.search(r'call\s+(0x[0-9a-f]+)', l)
        if m:
            note = names.get(int(m.group(1), 16), '?')
        m = re.search(r'(dword|qword|byte|word) ptr \[(0x[0-9a-f]{6,8})\]', l)
        if m:
            va = int(m.group(2), 16)
            if va in statics:
                note += (' ' if note else '') + statics[va]
            try:
                if 0x857000 <= va < 0x8a4000 and m.group(1) in ('dword', 'qword') and re.search(r'\tf\w+\t', l):
                    v = f32(va) if m.group(1) == 'dword' else f64(va)
                    consts[va] = (m.group(1), v)
                    note += f' ={v:.7g}'
            except Exception:
                pass
        res.append(l.rstrip() + (f'   ; {note}' if note else ''))
    return res, consts


def section(f, title, start, stop, listing_lines=True):
    raw = rb(start, stop - start)
    f.write(f'\n=== {title} [{start:#x} .. {stop:#x}) {stop - start} bytes, file offset {off(start):#x}, SHA-256(raw bytes) {hashlib.sha256(raw).hexdigest()} ===\n')
    if listing_lines:
        lines, consts = listing(start, stop)
        f.write('\n'.join(lines) + '\n')
        if consts:
            f.write('\n--- float constants referenced by FPU ops in this range ---\n')
            for va in sorted(consts):
                t, v = consts[va]
                f.write(f'  {va:#x} {t:5} = {v:.9g}  {statics.get(va, "")}\n')


def datablock(f, title, start, n, kind='f'):
    raw = rb(start, n)
    f.write(f'\n=== DATA {title} [{start:#x} .. {start + n:#x}) SHA-256 {hashlib.sha256(raw).hexdigest()} ===\n')
    for i in range(0, n, 4):
        va = start + i
        w = struct.unpack('<I', rb(va, 4))[0]
        f.write(f'  {va:#x}: {w:#010x}  f32={f32(va):.9g}  {statics.get(va, "")}\n')


def write(name, header, items):
    with open(os.path.join(OUT, name), 'w') as f:
        f.write(f'# {header}\n# exe: {EXE} sha256={hashlib.sha256(data).hexdigest()} (read-only; never executed)\n')
        f.write('# objdump -d -M intel --no-show-raw-insn; names from gta-reversed-master (RH_Scoped*Install / StaticRef)\n')
        for it in items:
            if it[0] == 'code':
                section(f, *it[1:])
            else:
                datablock(f, *it[1:])


write('exe-quad.txt', 'CQuadBike (VEHICLE_TYPE_QUAD)', [
    ('code', 'CQuadBike::CQuadBike ctor (bike handling pointer, subtype quad, SetupSuspensionLines)', 0x6CE370, 0x6CE460),
    ('code', 'CQuadBike::ProcessControl (turn-speed damping, local player only) [NOT reversed in gta-reversed]', 0x6CDCC0, 0x6CE011),
    ('code', 'CQuadBike::ProcessControlInputs (LeanFwd smoothing)', 0x6CE020, 0x6CE270),
    ('code', 'CQuadBike::ProcessAI (lean torques, air steering, rider LeanAngle)', 0x6CE460, 0x6CEAD0),
    ('data', 'bDoQuadDamping / QUAD_HBSTEER_ANIM_MULT / vecQuadResistance', 0x8D3450, 0x14),
    ('data', 'local default block read by ProcessControl (0.995, 0.5, 1.0, 1.0)', 0x871ABC, 0x10),
])
write('exe-flying-control.txt', 'CVehicle::FlyingControl (all flight models) and HeightAboveCeiling', [
    ('code', 'CVehicle::FlyingControl (ends at the ret 0x14 @0x6DAEE1)', 0x6D85F0, 0x6DAEF0),
    ('code', 'CVehicle::HeightAboveCeiling', 0x6D2600, 0x6D2700),
])
write('exe-plane.txt', 'CPlane input / flying-car stuff / landing gear', [
    ('code', 'CPlane::ProcessControlInputs [NOT reversed]', 0x6CADD0, 0x6CB7C0),
    ('code', 'CPlane::ProcessFlyingCarStuff [NOT reversed]', 0x6CB7C0, 0x6CC4B0),
    ('code', 'CPlane::SetGearUp / SetGearDown', 0x6CAC20, 0x6CACB0),
    ('code', 'CPlane::ProcessControl [NOT reversed]', 0x6C9260, 0x6C94A0),
    ('code', 'CPlane::PreRender [NOT reversed]', 0x6C94A0, 0x6CAB70),
    ('data', 'CPlane statics (HARRIER_NOZZLE_*, PLANE_*_PROP_SPEED, NOZZLE rate)', 0x8D33BC, 0x28),
])
write('exe-heli.txt', 'CHeli::ProcessFlyingCarStuff', [
    ('code', 'CHeli::ProcessControlInputs [NOT reversed]', 0x6C4830, 0x6C4E60),
    ('code', 'CHeli::PreRender [NOT reversed]', 0x6C5420, 0x6C58E0),
    ('code', 'CPhysical::ApplyAirResistance (vehicle branch: move (1-|v|*airRes)^dt, turn *0.99)', 0x544C40, 0x544D50),
    ('code', 'CHeli::ProcessFlyingCarStuff [NOT reversed]', 0x6C4E60, 0x6C5420),
])
write('exe-trailer.txt', 'CTrailer / CAutomobile tow link', [
    ('code', 'CTrailer::ProcessControl', 0x6CED20, 0x6CEE50),
    ('code', 'CTrailer::GetTowHitchPos', 0x6CEEA0, 0x6CEFB0),
    ('code', 'CTrailer::BreakTowLink', 0x6CEFB0, 0x6CF030),
    ('code', 'CTrailer::ScanForTowLink', 0x6CF030, 0x6CF1A0),
    ('code', 'CTrailer::GetTowBarPos', 0x6CFD60, 0x6CFDF0),
    ('code', 'CTrailer::SetTowLink', 0x6CFDF0, 0x6CFFD0),
    ('code', 'CAutomobile::GetTowHitchPos / GetTowBarPos / SetTowLink', 0x6AF1D0, 0x6AF2F0),
    ('code', 'CAutomobile::SetTowLink', 0x6B4410, 0x6B45E0),
    ('data', 'trailer constants (TRAILER_TOWED_MINRATIO, RELINK_TRAILER_DIFF_LIMIT_XY/Z)', 0x8D346C, 0xC),
])
write('exe-train.txt', 'CTrain speed / ProcessControl entry points (evidence for the plan only)', [
    ('code', 'CTrain::SetTrainSpeed / SetTrainCruiseSpeed', 0x6F5E20, 0x6F5E70),
    ('code', 'CTrain::ProcessControl', 0x6F86A0, 0x6F8A00),
])

# ---- data evidence (read-only) -------------------------------------------------
cfg = open(f'{GD}/data/handling.cfg', errors='ignore').read().splitlines()
ide = open(f'{GD}/data/vehicles.ide', errors='ignore').read().splitlines()
with open(os.path.join(OUT, 'data-handling.txt'), 'w') as f:
    f.write(f'# handling.cfg sha256={hashlib.sha256(open(f"{GD}/data/handling.cfg","rb").read()).hexdigest()}\n')
    f.write(f'# vehicles.ide sha256={hashlib.sha256(open(f"{GD}/data/vehicles.ide","rb").read()).hexdigest()}\n')
    f.write('\n## handling.cfg: rows whose name is QUADBIKE (car row + `!` bike row)\n')
    for i, l in enumerate(cfg, 1):
        t = l.split()
        if t and t[0].lstrip('!%$') == 'QUADBIKE' or (len(t) > 1 and t[0] in '!%$' and t[1] == 'QUADBIKE'):
            f.write(f'{i}: {l}\n')
    f.write('\n## handling.cfg: every `$` flying row (the project parser does not read these yet)\n')
    for i, l in enumerate(cfg, 1):
        if l.startswith('$'):
            f.write(f'{i}: {l}\n')
    f.write('\n## vehicles.ide rows of type plane/heli/quad/trailer/train\n')
    for l in ide:
        t = [x.strip() for x in l.split(',')]
        if len(t) > 3 and t[3] in ('plane', 'heli', 'quad', 'trailer', 'train'):
            f.write(f'{l.strip()}\n')
print('ok')
