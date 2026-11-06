#!/usr/bin/env python3
"""Read-only: find the NUL-terminated ASCII FX/particle system names inside gta_sa.exe (.rdata/.data) and every
`push imm32` / `mov reg, imm32` code reference to them in .text. Nothing is executed.
raw = VA - 0x400C00 (.text), VA - 0x858000 + 0x456800 (.rdata), VA - 0x8A4000 + 0x4A1C00 (.data).
Names are matched exactly (case-sensitive, trailing NUL); a suffix match inside a longer string simply has no code xref."""
import hashlib, re, struct, bisect, sys
EXE = "/Users/roman/Downloads/SA webasm/GTA San Andreas/gta_sa.exe"
data = open(EXE, "rb").read()
print("exe sha256", hashlib.sha256(data).hexdigest())
NAMES = ["molotov_flame", "flamethrower", "extinguisher", "spraycan", "camflash", "teargas", "teargasAD", "gunflash", "gunsmoke",
         "explosion_small", "explosion_medium", "explosion_large", "explosion_molotov", "explosion_tiny", "explosion_fuel_car",
         "smoke_flare", "riot_smoke", "prt_gunshell", "fire", "fire_med", "fire_large", "fire_car", "fire_bike", "Flame", "prt_smoke_huge"]
SECTIONS = [(0x401000, 0x857000, 0x400C00, "text"), (0x858000, 0x8A4000, 0x858000 - 0x456800, "rdata"), (0x8A4000, 0x8E4000, 0x8A4000 - 0x4A1C00, "data")]
def raw2va(raw):
    for lo, hi, delta, _ in SECTIONS:
        if lo - delta <= raw < hi - delta:
            return raw + delta
    return None
text_lo, text_hi = 0x401000, 0x857000
text = data[text_lo - 0x400C00:text_hi - 0x400C00]
for name in NAMES:
    needle = name.encode() + b"\x00"  # strings sit directly after float data, so no leading-NUL anchor
    vas = []
    for m in re.finditer(re.escape(needle), data):
        va = raw2va(m.start())
        if va is not None and va >= 0x858000:
            vas.append(va)
    print(f"\n{name}: string VA(s) {[hex(v) for v in vas]}")
    for va in vas:
        pat = struct.pack("<I", va)
        for m in re.finditer(re.escape(pat), text):
            i = m.start()
            op = text[i - 1] if i else 0
            if op in (0x68,) or 0xB8 <= op <= 0xBF:  # push imm32 / mov r32, imm32
                print(f"  xref @ {text_lo + i - 1:#x} (opcode {op:#04x})")
