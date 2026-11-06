#!/usr/bin/env python3
"""Wave 2 asset-package staging (READ-ONLY against the live tree).

Extracts the four Wave-2 package files from game-src/original-extend (byte-identical
to the game install), inventories them against the served manifest (read-only), and
stages raw files + manifest addenda + staging zips under /tmp/asset-prep-2026-10-23.

IMG format: VER2 archive — 2048-byte sectors; directory at sector `dir_offset` with
`entries` 32-byte rows (offset u32, size u16[2 sectors], name[24]). Mirrors the
importer's own reader (opensa-main/scripts/lib/game.ts openArchive) and the
vehicle-tuning probe (samp-web/docs/vehicle-tuning-2026-10-23/scripts/rwdump.py).
No game code is executed.
"""
import json
import re
import struct
import sys
import zlib
from pathlib import Path

ROOT = Path('/Users/roman/Downloads/SA webasm')
SRC = ROOT / 'opensa-main/game-src/original-extend'
IMG = SRC / 'models/gta3.img'
MANIFEST = ROOT / 'opensa-main/static/games/original-extend-0.2.0/manifest.json'
OUT = Path('/tmp/asset-prep-2026-10-23')
ZIP_MTIME = (1985, 1, 1, 0, 0, 0)  # scripts/build-game.ts ZIP_MTIME
SECTOR = 2048

# ---------------------------------------------------------------- IMG reader

def img_dir(path):
    entries = {}
    with open(path, 'rb') as f:
        header = f.read(8)
        assert header[:4] == b'VER2', header
        n = struct.unpack('<I', header[4:])[0]
        for _ in range(n):
            off, s1, s2, nm = struct.unpack('<IHH24s', f.read(32))
            name = nm.split(b'\0')[0].decode('latin1').lower()
            entries[name] = (off * SECTOR, s1 * SECTOR)  # size padded to sector count
    return entries


def img_read(entries, name, pad_ok=True):
    off, size = entries[name]
    with open(IMG, 'rb') as f:
        f.seek(off)
        return f.read(size)

# ------------------------------------------------- served manifest (read-only)

manifest = json.loads(MANIFEST.read_text())
SERVED = manifest['entries']

# ---------------------------------------------------------------- data parses

weap_defs = {}  # modelId -> (modelName, txdName)
in_weap = False
for line in (SRC / 'data/default.ide').read_text(errors='replace').splitlines():
    s = line.strip()
    if s == 'weap':
        in_weap = True
        continue
    if in_weap:
        if s.startswith('#') or not s:
            continue
        parts = [p.strip() for p in s.split(',')]
        if len(parts) >= 3 and parts[0].isdigit():
            weap_defs[int(parts[0])] = (parts[1].lower(), parts[2].lower())

# weapon id -> model id (weapon.dat col E; cross-checked against the
# weapon-inventory README table which is native-evidenced from both files).
WEAPON_ID_TO_MODEL = {
    1: 331, 2: 333, 3: 334, 4: 335, 5: 336, 6: 337, 7: 338, 8: 339, 9: 341,
    10: 321, 11: 322, 12: 323, 13: 324, 14: 325, 15: 326,
    16: 342, 17: 343, 18: 344,
    35: 359, 36: 360, 37: 361,
    39: 363, 40: 364, 41: 365, 42: 366, 43: 367, 44: 368, 45: 369, 46: 371,
}
WEAPON_EXPECTED_DFF = {  # from docs/weapon-inventory-2026-10-23 README §2 (native)
    1: 'brassknuckle', 2: 'golfclub', 3: 'nitestick', 4: 'knifecur', 5: 'bat',
    6: 'shovel', 7: 'poolcue', 8: 'katana', 9: 'chnsaw',
    10: 'gun_dildo1', 11: 'gun_dildo2', 12: 'gun_vibe1', 13: 'gun_vibe2',
    14: 'flowera', 15: 'gun_cane', 16: 'grenade', 17: 'teargas', 18: 'molotov',
    35: 'rocketla', 36: 'heatseek', 37: 'flame', 39: 'satchel', 40: 'bomb',
    41: 'spraycan', 42: 'fire_ex', 43: 'camera', 44: 'nvgoggles', 45: 'irgoggles',
    46: 'gun_para',
}

# 48 generic components: id -> dff name (docs/vehicle-tuning-2026-10-23 evidence
# component-table.md, "dff served: no" rows; every one uses txd `vehicle`).
COMPONENTS = {
    1000: 'spl_b_mar_m', 1001: 'spl_b_bab_m', 1002: 'spl_b_bar_m', 1003: 'spl_b_mab_m',
    1004: 'bnt_b_sc_m', 1005: 'bnt_b_sc_l', 1006: 'rf_b_sc_r', 1007: 'wg_l_b_ssk',
    1008: 'nto_b_l', 1009: 'nto_b_s', 1010: 'nto_b_tw', 1011: 'bnt_b_sc_p_m',
    1012: 'bnt_b_sc_p_l', 1013: 'lgt_b_rspt', 1014: 'spl_b_bar_l', 1015: 'spl_b_bbr_l',
    1016: 'spl_b_bbr_m', 1017: 'wg_r_b_ssk', 1018: 'exh_b_ts', 1019: 'exh_b_t',
    1020: 'exh_b_l', 1021: 'exh_b_m', 1022: 'exh_b_s', 1023: 'spl_b_bbb_m',
    1024: 'lgt_b_sspt', 1025: 'wheel_or1',
    1073: 'wheel_sr6', 1074: 'wheel_sr3', 1075: 'wheel_sr2', 1076: 'wheel_lr4',
    1077: 'wheel_lr1', 1078: 'wheel_lr3', 1079: 'wheel_sr1', 1080: 'wheel_sr5',
    1081: 'wheel_sr4', 1082: 'wheel_gn1', 1083: 'wheel_lr2', 1084: 'wheel_lr5',
    1085: 'wheel_gn2', 1086: 'stereo', 1087: 'hydralics',
    1096: 'wheel_gn3', 1097: 'wheel_gn4', 1098: 'wheel_gn5',
    1142: 'bntr_b_ov', 1143: 'bntl_b_ov', 1144: 'bntr_b_sq', 1145: 'bntl_b_sq',
}

PAINTJOB_MODELS = ['blade', 'broadway', 'camper', 'elegy', 'flash', 'jester',
                   'remingtn', 'savanna', 'slamvan', 'stratum', 'sultan',
                   'tornado', 'uranus']

# carmods linkage sets (packages/game/src/vehicle/tuning-carmods-data.ts)
carmods_src = (ROOT / 'opensa-main/packages/game/src/vehicle/tuning-carmods-data.ts').read_text()
carmods_names = set(re.findall(r"'([a-z0-9_]+)'", carmods_src))

# ---------------------------------------------------------------- helpers

def sha256(b):
    import hashlib
    return hashlib.sha256(b).hexdigest()


def served(name):
    return SERVED.get(name)

# ------------------------------------------------- zip staging (packChunks copy)
# Replicates scripts/build-game.ts packChunks for one additive group:
# chunkByHash with target 50MB (our totals are far below → single bucket),
# localeCompare sort, .txd stored / others deflate 6, mtime 1985-01-01,
# file name `<group>-<sha1[:12]>.zip`.

def locale_key(s):
    return s  # python sort ~= JS localeCompare for ascii lowercase names


def build_staging_zip(group, files):
    """files: list of (name, bytes). Returns (zip_bytes, chunk_info, entries_index)."""
    import io
    ordered = sorted(files, key=lambda f: locale_key(f[0]))
    zbuf = io.BytesIO()
    central = []
    offset = 0
    for name, data in ordered:
        method = 0 if name.endswith('.txd') else 8
        crc = zlib.crc32(data) & 0xffffffff
        if method == 8:
            comp = zlib.compressobj(6, zlib.DEFLATED, -15)
            payload = comp.compress(data) + comp.flush()
        else:
            payload = data
        nb = name.encode('ascii')
        date, time_ = 0x21, 0  # 1980-01-01 placeholder replaced below (see note)
        # DOS time for 1985-01-01 00:00:00 → date = ((1985-1980)<<9)|(1<<5)|1
        dos_date = ((1985 - 1980) << 9) | (1 << 5) | 1
        dos_time = 0
        local = struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, 0, method, dos_time,
                            dos_date, crc, len(payload), len(data), len(nb), 0) + nb
        zbuf.write(local)
        zbuf.write(payload)
        central.append((name, method, crc, len(payload), len(data), offset, len(nb)))
        offset += len(local) + len(payload)
    cd_start = offset
    for name, method, crc, csize, usize, loff, nlen in central:
        nb = name.encode('ascii')
        zbuf.write(struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 20, 20, 0, method,
                               0, 0, crc, csize, usize, nlen, 0, 0, 0, 0, 0, loff) + nb)
    cd_bytes = zbuf.tell() - cd_start
    zbuf.write(struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, len(central), len(central),
                           cd_bytes, cd_start, 0))
    zip_bytes = zbuf.getvalue()
    import hashlib
    hash12 = hashlib.sha1(zip_bytes).hexdigest()[:12]
    chunk = {
        'bytes': len(zip_bytes),
        'cached': True,
        'entries': len(central),
        'file': f'{group}-{hash12}.zip',
        'hash': hash12,
    }
    # entries index in the served manifest schema (PackedEntry; offset = data start)
    entries = {}
    for name, method, crc, csize, usize, loff, nlen in central:
        entries[name] = {
            'bytes': csize, 'chunk': chunk['file'], 'crc': crc,
            'method': method, 'offset': loff + 30 + nlen, 'size': usize,
        }
    return zip_bytes, chunk, entries


def stage_package(pkg, models, textures, note=''):
    """models/textures: list of (name, bytes). Writes raw/ + zips + addendum."""
    d = OUT / pkg
    raw = d / 'raw'
    raw.mkdir(parents=True, exist_ok=True)
    for name, data in models + textures:
        (raw / name).write_bytes(data)
    chunks = {}
    addendum_entries = {}
    for group, files in (('models', models), ('textures', textures)):
        if not files:
            continue
        zb, chunk, idx = build_staging_zip(group, files)
        (d / chunk['file']).write_bytes(zb)
        chunks[group] = [chunk]
        addendum_entries.update(idx)
    addendum = {
        '_note': ('STAGED ADDENDUM ONLY — NOT APPLIED. Zip hashes/offsets are from the '
                  'staging zip built by scripts/stage.py; the real importer re-packs and '
                  're-hashes at apply time. ' + note).strip(),
        'chunks': chunks,
        'entries': addendum_entries,
    }
    (d / 'manifest-addendum.json').write_text(json.dumps(addendum, indent=2, sort_keys=True) + '\n')
    return addendum

# ================================================================ run

img = img_dir(IMG)

report = {}

# ---------------- Package A: 29 non-firearm held models
pkg_a_models, pkg_a_rows, a_errors = [], [], []
for wid in sorted(WEAPON_ID_TO_MODEL):
    mid = WEAPON_ID_TO_MODEL[wid]
    if mid not in weap_defs:
        a_errors.append(f'id {wid}: model id {mid} missing from default.ide weap')
        continue
    dff, txd = weap_defs[mid]
    if WEAPON_EXPECTED_DFF[wid] != dff:
        a_errors.append(f'id {wid}: default.ide says {dff}, expected {WEAPON_EXPECTED_DFF[wid]}')
    dff_name, txd_name = f'{dff}.dff', f'{txd}.txd'
    if dff_name not in img:
        a_errors.append(f'id {wid}: {dff_name} not in gta3.img')
        continue
    data = img_read(img, dff_name)
    row = {
        'weapon_id': wid, 'model_id': mid, 'dff': dff_name, 'txd': txd_name,
        'bytes': len(data), 'sha256': sha256(data),
        'dff_served': served(dff_name) is not None,
        'txd_served': served(txd_name) is not None,
        'txd_manifest_chunk': served(txd_name)['chunk'] if served(txd_name) else None,
    }
    pkg_a_rows.append(row)
    if not row['dff_served']:
        pkg_a_models.append((dff_name, data))
report['A'] = {'rows': pkg_a_rows, 'errors': a_errors}
a_dff = [(n, b) for n, b in pkg_a_models]
stage_a = stage_package('pkg-a-held-weapons', a_dff, [], note='Package A: 29 non-firearm weapon ids, held-model DFFs (TXDs already served).')
report['A']['staged'] = {'models_entries': len(a_dff), 'chunk': stage_a['chunks'].get('models')}
(OUT / 'pkg-a-held-weapons/inventory.json').write_text(json.dumps(report['A'], indent=2, sort_keys=True))

# ---------------- Package B: 48 generic components + paintjob TXDs
pkg_b_models, pkg_b_rows, b_errors = [], [], []
for cid in sorted(COMPONENTS):
    name = COMPONENTS[cid]
    f = f'{name}.dff'
    if f not in img:
        b_errors.append(f'{cid} {f}: not in gta3.img')
        continue
    data = img_read(img, f)
    row = {
        'component_id': cid, 'dff': f, 'txd': 'vehicle',
        'bytes': len(data), 'sha256': sha256(data),
        'dff_served': served(f) is not None,
        'txd_served': served('vehicle.txd') is not None,
        'in_carmods_data': name in carmods_names,
    }
    pkg_b_rows.append(row)
    if not row['dff_served']:
        pkg_b_models.append((f, data))
report['Bcomp'] = {'rows': pkg_b_rows, 'errors': b_errors}

paint_re = re.compile('^(' + '|'.join(PAINTJOB_MODELS) + r')[0-9]\.txd$')
paintjob_names = sorted(n for n in img if paint_re.match(n))
pkg_b_textures, pj_rows = [], []
for n in paintjob_names:
    data = img_read(img, n)
    row = {'txd': n, 'bytes': len(data), 'sha256': sha256(data), 'served': served(n) is not None}
    pj_rows.append(row)
    if not row['served']:
        pkg_b_textures.append((n, data))
report['Bpaint'] = {'rows': pj_rows, 'count': len(paintjob_names)}
stage_b = stage_package('pkg-b-tuning', pkg_b_models, pkg_b_textures,
                        note='Package B: 48 generic component DFFs + paintjob remap TXDs (vehicle.txd already served).')
report['Bcomp']['staged'] = {'models_entries': len(pkg_b_models), 'chunk': stage_b['chunks'].get('models')}
report['Bpaint']['staged'] = {'textures_entries': len(pkg_b_textures), 'chunk': stage_b['chunks'].get('textures')}
(OUT / 'pkg-b-tuning/inventory.json').write_text(
    json.dumps({'components': report['Bcomp'], 'paintjobs': report['Bpaint']}, indent=2, sort_keys=True))

# ---------------- Package C: skins 1-6, 8
ped_ids = set()
in_peds = False
for line in (SRC / 'data/peds.ide').read_text(errors='replace').splitlines():
    s = line.strip()
    if s == 'peds':
        in_peds = True
        continue
    if in_peds:
        parts = s.split(',')
        if parts and parts[0].strip().isdigit():
            ped_ids.add(int(parts[0].strip()))
(OUT / 'pkg-c-skins').mkdir(parents=True, exist_ok=True)
(OUT / 'pkg-d-fonts').mkdir(parents=True, exist_ok=True)
report['C'] = {
    'checked_ids': [1, 2, 3, 4, 5, 6, 8],
    'rows_in_peds_ide': {str(i): (i in ped_ids) for i in [1, 2, 3, 4, 5, 6, 8]},
    'peds_ide_id_range': [min(ped_ids), max(ped_ids)],
    'peds_ide_count': len(ped_ids),
    'note': 'peds.ide (game-src/original-extend/data/peds.ide, byte-identical to install) defines only ids '
            + f'{sorted(ped_ids)[:3]}..{max(ped_ids)}; ids 1-6 and 8 have no row, no model-name mapping exists '
            'anywhere in the shipped data (only peds section in data/ is peds.ide).',
}
(OUT / 'pkg-c-skins/inventory.json').write_text(json.dumps(report['C'], indent=2, sort_keys=True))

# ---------------- Package D: models/fonts.txd
fonts_path = SRC / 'models/fonts.txd'
data = fonts_path.read_bytes()
entry = served('models/fonts.txd')
report['D'] = {
    'file': 'models/fonts.txd', 'bytes': len(data), 'sha256': sha256(data),
    'crc32_install': zlib.crc32(data) & 0xffffffff,
    'served': entry is not None,
    'manifest_entry': entry,
    'crc_matches_manifest': entry is not None and (zlib.crc32(data) & 0xffffffff) == entry['crc'],
}
(OUT / 'pkg-d-fonts/inventory.json').write_text(json.dumps(report['D'], indent=2, sort_keys=True))

# ---------------- summary
summary = {
    'A': {'weapon_rows': len(pkg_a_rows), 'errors': a_errors,
          'dff_staged': len(a_dff), 'bytes_staged': sum(len(b) for _, b in a_dff)},
    'B': {'component_rows': len(pkg_b_rows), 'errors': b_errors,
          'components_staged': len(pkg_b_models), 'component_bytes': sum(len(b) for _, b in pkg_b_models),
          'paintjob_txds_found': len(paintjob_names), 'paintjobs_staged': len(pkg_b_textures),
          'paintjob_bytes': sum(len(b) for _, b in pkg_b_textures)},
    'C': report['C'],
    'D': report['D'],
}
(OUT / 'summary.json').write_text(json.dumps(summary, indent=2, sort_keys=True))
print(json.dumps(summary, indent=2)[:4000])
if a_errors or b_errors:
    print('ERRORS:', a_errors, b_errors, file=sys.stderr)
    sys.exit(1)
