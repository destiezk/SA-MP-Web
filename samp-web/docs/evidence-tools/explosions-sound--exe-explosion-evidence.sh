#!/bin/zsh
# Read-only: disassembly excerpts + data reads from the user's gta_sa.exe (objdump only, NEVER executed).
# Output: exe-explosion-evidence.txt
EXE="/Users/roman/Downloads/SA webasm/GTA San Andreas/gta_sa.exe"
SAMP="/Users/roman/Downloads/SA webasm/GTA San Andreas/samp.dll"
dis() { echo; echo "=== $1 [$2 .. $3] ==="; objdump -d -M intel --start-address=$2 --stop-address=$3 "$EXE" | tail -n +5 | cut -c1-110; }
echo "gta_sa.exe  sha256 $(shasum -a 256 "$EXE" | cut -d' ' -f1)"
echo "samp.dll    sha256 $(shasum -a 256 "$SAMP" | cut -d' ' -f1)  (code is virtualized in .poop0/1/2 — not disassembled)"
dis "script command 0x0948 ADD_EXPLOSION_VARIABLE_SHAKE handler (jump-table entry 0x948-0x8FC of the table at 0x477C0C = 0x4774DA): CollectParameters(5) -> [0xA43C78..0xA43C88] = x y z type shake; call CExplosion::AddExplosion(victim=0, creator=0, type=[A43C84], pos(x,y,z), lifetime=0, usesSound=1, cameraShake=[A43C88], invisible=0)" 0x4774DA 0x477545
dis "CCamera::CamShake (0x50A9F0): ecx+0x5C = m_nCamShakeStart, ecx+0x12C = m_fCamShakeForce" 0x50A9F0 0x50AB00
dis "per-frame shake application inside CCamera::Process (0x52C7CE..): force - dt_ms*0.00028 clamped [0,2], three random nibbles (n-7) * force * 0.1 added to [esi+0x9A4/0x9A8/0x9AC]" 0x52C7CE 0x52C8B6
python3 -I - <<'PY'
import struct
f = open("/Users/roman/Downloads/SA webasm/GTA San Andreas/gta_sa.exe", 'rb').read()
def rd(va, n=4):  # .text file 0x400 <- VA 0x401000; .rdata file 0x456800 <- VA 0x858000
    off = 0x400 + va - 0x401000 if va < 0x858000 else 0x456800 + va - 0x858000
    return f[off:off + n]
print(); print("=== float constants used by the shake application ===")
for va, what in [(0x863280, 'force decay per millisecond'), (0x858B1C, 'per-nibble scale'), (0x858CA0, 'force clamp max'), (0x858B50, 'force clamp min')]:
    print(hex(va), struct.unpack('<f', rd(va))[0], what)
print(); print("=== script-command handler table 0x8A6168 (index = command/100): entry 23 (0x900..0x963) =",
      hex(struct.unpack('<I', f[0x4A1C00 + 0x8A6168 - 0x8A4000 + 4 * 23:][:4])[0]))
PY
