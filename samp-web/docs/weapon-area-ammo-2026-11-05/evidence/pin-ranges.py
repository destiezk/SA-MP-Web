#!/usr/bin/env python3
"""Re-pin the raw byte ranges cited by ../README.md straight from gta_sa.exe (read-only, nothing executed).
Run: python3 -I pin-ranges.py > ranges-2026-11-05.json.  raw offset = VA - 0x400C00 for .text; .rdata = VA - 0x858000 + 0x456800."""
import hashlib, json, struct
EXE = "/Users/roman/Downloads/SA webasm/GTA San Andreas/gta_sa.exe"
data = open(EXE, "rb").read()
TEXT = lambda va: va - 0x400C00
RDATA = lambda va: va - 0x858000 + 0x456800
RANGES = [
    ("CWeapon::Fire", 0x742300, 0x742A00),
    ("CWeapon::Fire jump tables (weapon-type arms 0x742A0C/0x742A30, ammo-state arms 0x742A4C/0x742A58)", 0x742A0C, 0x742A71),
    ("CWeapon::FireAreaEffect", 0x73E800, 0x73EC40),
    ("CWeapon::TakePhotograph head (MODE_CAMERA gate 0x73C22A)", 0x73C1F0, 0x73C240),
    ("Fx_c::TriggerGunshot", 0x4A0DE0, 0x4A0F9D),
    ("CWeapon::FireInstantHit TriggerGunshot dispatch (0x740C55-0x740DAC)", 0x740C55, 0x740DAC),
    ("CWeapon::FireInstantHit gunshell/gunshot jump tables (0x741334/0x741348)", 0x741334, 0x741359),
    ("CPed::DoGunFlash", 0x5DF340, 0x5DF3F2),
    ("CPed::AddWeaponModel gunflash frame lookup (0x5E5F19-0x5E5F4A)", 0x5E5F19, 0x5E5F4A),
]
out = {"exeSha256": hashlib.sha256(data).hexdigest(), "ranges": [], "floats": []}
for name, a, b in RANGES:
    blob = data[TEXT(a):TEXT(b)]
    out["ranges"].append({"name": name, "va": f"{a:#x}-{b:#x}", "bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()})
for va, what in [(0x85A6E8, "TriggerGunshot camera gate (squared)"), (0x86C2FC, "CWeapon::Fire 0x7429D1: (loopEnd-loopStart) * -900, subtracted from now (non-area delay path)"), (0x858628, "completion 100.0")]:
    raw = data[RDATA(va):RDATA(va) + 4]
    out["floats"].append({"va": f"{va:#x}", "what": what, "bytes": raw.hex(), "value": struct.unpack("<f", raw)[0]})
print(json.dumps(out, indent=2))
