#!/usr/bin/env python3
"""Wave 3 pins (muzzle light + brass). Read-only. Run: python3 -I pin-wave3.py > ranges-wave3-2026-11-05.json
raw offset = VA - 0x400C00 (.text); .rdata = VA - 0x858000 + 0x456800."""
import hashlib, json, struct
EXE = "/Users/roman/Downloads/SA webasm/GTA San Andreas/gta_sa.exe"
d = open(EXE, "rb").read()
T = lambda va: va - 0x400C00
R = lambda va: va - 0x858000 + 0x456800
RANGES = [
    ("FireInstantHit brass arms + 0x900-ms cadence throttle (0x740c8c-0x740cfc)", 0x740C8C, 0x740CFC),
    ("FireInstantHit CPointLights::AddLight call args (0x740cfc-0x740d6d)", 0x740CFC, 0x740D6D),
    ("FireInstantHit brass position + AddGunshell call (0x740dac-0x740e3a)", 0x740DAC, 0x740E3A),
    ("FireInstantHit type jump tables (0x741334-0x741359)", 0x741334, 0x741359),
    ("CWeapon::AddGunshell (0x73a3e0-0x73a530)", 0x73A3E0, 0x73A530),
]
out = {"exeSha256": hashlib.sha256(d).hexdigest(), "ranges": [], "floats": [], "typeToArm": {}}
for n, a, b in RANGES:
    blob = d[T(a):T(b)]
    out["ranges"].append({"name": n, "va": f"{a:#x}-{b:#x}", "bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()})
for va, what in [(0x858624, "AddGunshell xy velocity multiplier"), (0x858628, "AddGunshell squared camera gate"),
                 (0x858978, "FireInstantHit cadence scale (loopEnd-loopStart)*900"), (0x858C7C, "rand scale"),
                 (0x859934, "rand factor 0.06"), (0x858BA4, "rand factor 20"), (0x862D50, "launch Z base")]:
    raw = d[R(va):R(va) + 4]
    out["floats"].append({"va": f"{va:#x}", "what": what, "bytes": raw.hex(), "value": struct.unpack("<f", raw)[0]})
tab = d[T(0x741348):T(0x741348) + 17]
out["typeToArm"] = {str(22 + i): v for i, v in enumerate(tab)}
out["armPointers"] = [hex(struct.unpack("<I", d[T(0x741334) + 4 * i:T(0x741334) + 4 * i + 4])[0]) for i in range(5)]
print(json.dumps(out, indent=2))
