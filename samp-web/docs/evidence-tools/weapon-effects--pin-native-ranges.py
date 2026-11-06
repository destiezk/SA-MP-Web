#!/usr/bin/env python3
"""SHA-256 over raw gta_sa.exe bytes for the ranges dumped next to this file (read-only; nothing executed). raw = VA - 0x400C00 (.text)."""
import hashlib, json
EXE = "/Users/roman/Downloads/SA webasm/GTA San Andreas/gta_sa.exe"
data = open(EXE, "rb").read()
RANGES = [
    ("CWeapon::DoWeaponEffect (flamethrower 0x25 / spraycan 0x29 / extinguisher 0x2A -> FX name, CreateFxSystem, Play, CopyParentMatrix)", 0x73E690, 0x73E7F0),
    ("CWeapon::TakePhotograph head (camflash)", 0x73C1F0, 0x73C240),
    ("CProjectileInfo::AddProjectile teargas branch (teargasAD attached to the projectile)", 0x7386A7, 0x7386E0),
    ("CPed::AddWeaponModel molotov_flame block", 0x5E5F10, 0x5E6010),
]
out = {"exeSha256": hashlib.sha256(data).hexdigest(), "ranges": []}
for name, a, b in RANGES:
    blob = data[a - 0x400C00:b - 0x400C00]
    out["ranges"].append({"name": name, "va": f"{a:#x}-{b:#x}", "bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()})
print(json.dumps(out, indent=2))
