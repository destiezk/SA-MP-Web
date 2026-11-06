#!/usr/bin/env python3
"""Read-only: summarise the effects.fxp systems the weapon effects use (first keyframe VALs per info block).
Usage: python3 -I extract-fxp-systems.py > effects-fxp-systems.txt"""
import hashlib, re
P = "/Users/roman/Downloads/SA webasm/GTA San Andreas/models/effects.fxp"
raw = open(P, "rb").read()
print("effects.fxp sha256", hashlib.sha256(raw).hexdigest())
t = raw.decode("latin1").replace("\r", "")
parts = re.split(r"\nFILENAME: ", t)[1:]
print("systems with a FILENAME header:", len(parts), "(the file's own count line says 109)")
WANT = ["molotov_flame", "flamethrower", "spraycan", "extinguisher", "camflash", "teargas", "teargasAD", "explosion_small",
        "explosion_medium", "explosion_large", "explosion_molotov", "explosion_tiny", "gunflash", "gunsmoke", "prt_gunshell", "fire_med"]
def first(block, info):
    m = re.search(r"FX_INFO_%s_DATA:[\s\S]*?(?=FX_INFO_|\Z)" % info, block)
    return re.findall(r"VAL: (\S+)", m.group(0))[:4] if m else None
for name in WANT:
    for p in parts:
        if re.search(r"\nNAME: %s\n" % re.escape(name), p):
            hdr = re.search(r"PLAYMODE: (\d+)\nCULLDIST: (\S+)", p)
            print(f"\n== {name}: PLAYMODE {hdr.group(1)} CULLDIST {hdr.group(2)} LENGTH {re.findall(chr(10)+'LENGTH: (\\S+)', p)[:1]}")
            for pr in re.split(r"FX_PRIM_BASE_DATA:\n", p)[1:]:
                print("  prim", re.match(r"NAME: (\S+)", pr).group(1), "| texture", re.search(r"TEXTURE: (\S+)", pr).group(1),
                      "| dstBlend", re.search(r"DSTBLENDID: (\d+)", pr).group(1),
                      "| emrate", first(pr, "EMRATE"), "| emlife", first(pr, "EMLIFE"), "| emspeed", first(pr, "EMSPEED"), "| size", first(pr, "SIZE"))
            break
