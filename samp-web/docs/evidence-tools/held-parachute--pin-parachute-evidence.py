#!/usr/bin/env python3
"""Read-only evidence pins for the held parachute / goggles pass (README.md).
Never executes anything from the game: raw byte reads + `objdump -d -M intel` (disassembly only).
  exe : raw = VA - 0x400C00 (.text)
  dll : raw = VA - 0x10000000 inside .text; .rdata raw = VA - 0x100D3000 + 0xD3000; .data raw = VA - 0x100EC000 + 0xEC000
Writes parachute-evidence.json (stdout redirect) and extracts/*.txt next to this script.
Run:  python3 -I evidence/pin-parachute-evidence.py > evidence/parachute-evidence.json"""
import hashlib, json, os, struct, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "../../../.."))
EXE = os.path.join(ROOT, "GTA San Andreas/gta_sa.exe")
DLL = os.path.join(ROOT, "GTA San Andreas/samp.dll")
SAA = os.path.join(ROOT, "GTA San Andreas/samp.saa")
SCM_DIR = os.path.join(ROOT, "SA-MP-main/scm")
OUT = os.path.join(HERE, "extracts")
os.makedirs(OUT, exist_ok=True)

def sha(b): return hashlib.sha256(b).hexdigest()
exe = open(EXE, "rb").read()
dll = open(DLL, "rb").read()

def exe_raw(va): return va - 0x400C00
def dll_raw(va):
    if 0x10001000 <= va < 0x100D3000: return va - 0x10000000
    if 0x100D3000 <= va < 0x100EC000: return va - 0x100D3000 + 0xD3000
    if 0x100EC000 <= va < 0x10105000: return va - 0x100EC000 + 0xEC000
    raise ValueError(hex(va))

def disasm(binary, a, b, name):
    text = subprocess.run(["objdump", "-d", "-M", "intel", f"--start-address={a:#x}", f"--stop-address={b:#x}", binary],
                          capture_output=True, text=True, check=True).stdout
    body = "\n".join(l for l in text.splitlines() if l.startswith("  ") or (l[:1] == "1" and ">:" not in l and ": " in l))
    open(os.path.join(OUT, name + ".txt"), "w").write(body + "\n")

EXE_RANGES = [
    ("CVisibilityPlugins::RenderWeaponPedsForPC (pinned by held-melee README)", 0x732F30, 0x733152, "exe-render-weapon-peds-0x732F30"),
    ("CPedIntelligence::GetUsingParachute", 0x6011B0, 0x601227, "exe-get-using-parachute-0x6011B0"),
    ("CPed::PutOnGoggles", 0x5E3AE0, 0x5E3B5C, "exe-put-on-goggles-0x5E3AE0"),
    ("CPed::TakeOffGoggles", 0x5E6010, 0x5E6078, "exe-take-off-goggles-0x5E6010"),
    ("CTaskComplexUseGoggles::CreateNextSubTask", 0x634F40, 0x634F82, "exe-task-use-goggles-next-0x634F40"),
    ("CTaskSimplePlayerOnFoot goggles branch (USE-type weapon 44/45 -> new CTaskComplexUseGoggles)", 0x6861BC, 0x686254, "exe-player-on-foot-goggles-0x6861BC"),
]
DLL_RANGES = [
    ("CPlayerPed::ApplyAnimation(packed id+flags) - splits 'LIB:NAME', calls the parachute hook for lib PARACHUTE", 0x100A9070, 0x100A91F5, "dll-apply-animation-0x100A9070"),
    ("CPlayerPed::ApplyParachuteAnim(name) - canopy per PARA_* clip, only while current weapon == 46", 0x100A7EE0, 0x100A811B, "dll-apply-parachute-anim-0x100A7EE0"),
    ("CPlayerPed::CreateParachuteObject - model 0xC3B (3131), attach, scale 0, PARA_OPEN_O", 0x100A7D90, 0x100A7ED7, "dll-create-parachute-0x100A7D90"),
    ("CPlayerPed::DestroyParachuteIfNotArmed - canopy dies while current weapon != 46", 0x100A7D00, 0x100A7D83, "dll-parachute-cleanup-0x100A7D00"),
    ("CPlayerPed::DestroyParachuteObject", 0x100A7CA0, 0x100A7CFA, "dll-parachute-destroy-0x100A7CA0"),
    ("CRemotePlayer special-action tail (cleanup tail-jump at 0x1001166B)", 0x10011624, 0x10011670, "dll-remote-special-tail-0x10011624"),
    ("CRemotePlayer on-foot update: weapon byte & 0x3F -> SetArmedWeapon / GiveWeapon 9999; sync anim -> ApplyAnimation", 0x10012F9F, 0x100130B2, "dll-remote-foot-weapon-anim-0x10012F9F"),
    ("CRemotePlayer state 0x13 path: DestroyParachuteObject call", 0x10013620, 0x1001367D, "dll-remote-state13-destroy-0x10013620"),
    ("local enter-vehicle key handler: current weapon 46 -> SetArmedWeapon(0,0) before entering", 0x10006DF3, 0x10006E09, "dll-local-unarm-0x10006DF3"),
    ("CPlayerPed unarm 46 (put/enter vehicle)", 0x100A6D08, 0x100A6D28, "dll-put-in-vehicle-unarm-0x100A6D08"),
    ("CPlayerPed unarm 46 (vehicle weapon re-apply)", 0x100A7850, 0x100A788E, "dll-vehicle-reapply-unarm-0x100A7850"),
    ("CPlayerPed::StartGoggles (unreferenced in .text)", 0x100AA730, 0x100AA7DB, "dll-start-goggles-0x100AA730"),
    ("CPlayerPed::StopGoggles (unreferenced in .text)", 0x100AA7E0, 0x100AA81D, "dll-stop-goggles-0x100AA7E0"),
    ("animation id -> 'LIB:NAME' string (id*36 + 0x100F158C, id 1..0x714)", 0x10098870, 0x10098892, "dll-animation-id-string-0x10098870"),
]

out = {"exeSha256": sha(exe), "sampDllSha256": sha(dll), "sampSaaSha256": sha(open(SAA, "rb").read()),
       "sampSaaNote": "SAA2 encrypted archive of the SA-MP scripts; NOT decoded here",
       "scm": {}, "exeRanges": [], "dllRanges": [], "animationIds": {}, "dllScriptOpcodes": {}}
for name, a, b, f in EXE_RANGES:
    disasm(EXE, a, b, f)
    out["exeRanges"].append({"name": name, "va": f"{a:#x}-{b:#x}", "bytes": b - a, "sha256": sha(exe[exe_raw(a):exe_raw(b)]), "extract": f"extracts/{f}.txt"})
for name, a, b, f in DLL_RANGES:
    disasm(DLL, a, b, f)
    out["dllRanges"].append({"name": name, "va": f"{a:#x}-{b:#x}", "bytes": b - a, "sha256": sha(dll[dll_raw(a):dll_raw(b)]), "extract": f"extracts/{f}.txt"})

# SA-MP vendor script source (read-only reference, SA-MP-main/scm): hashes + the PLAYER_PARACHUTE excerpt
for f in ("main.txt", "main.scm", "script.img"):
    out["scm"][f] = sha(open(os.path.join(SCM_DIR, f), "rb").read())
img = open(os.path.join(SCM_DIR, "script.img"), "rb").read()
n = struct.unpack_from("<I", img, 4)[0]
for i in range(n):
    off, sz1, sz2, nm = struct.unpack_from("<IHH24s", img, 8 + 32 * i)
    if nm.split(b"\0")[0] == b"player_parachute.scm":
        out["scm"]["script.img:player_parachute.scm"] = {"offset": off * 2048, "bytes": sz1 * 2048, "sha256": sha(img[off * 2048:off * 2048 + sz1 * 2048])}
lines = open(os.path.join(SCM_DIR, "main.txt"), encoding="latin-1").read().split("\n")
start = next(i for i, l in enumerate(lines) if "External script 10 (PLAYER_PARACHUTE)" in l)
end = next(i for i, l in enumerate(lines) if "External script 11 (ROULETTE)" in l)
excerpt = "\n".join(l for l in lines[start:end] if l.strip())
open(os.path.join(OUT, "scm-player-parachute-main.txt-excerpt.txt"), "w").write(excerpt + "\n")
out["scm"]["excerpt"] = {"mainTxtLines": f"{start + 1}-{end}", "sha256": sha(excerpt.encode())}

# animation ids straight from the user's samp.dll table (1-based wire id, record = 36 bytes at 0x100F158C + 36*id)
def anim(i):
    r = dll_raw(0x100F158C + 36 * i)
    return dll[r:r + 36].split(b"\0")[0].decode()
assert struct.unpack_from("<H", dll, dll_raw(0x10098875) - 0 + 0)[0] is not None
out["animationIds"]["tableSize"] = 0x714
for i in range(1, 0x715):
    s = anim(i)
    if s.startswith("PARACHUTE:") or s in ("GOGGLES:GOGGLES_PUT_ON", "PED:FALL_SKYDIVE", "PED:FALL_GLIDE"):
        out["animationIds"][str(i)] = s
# ScriptCommand format records used by the canopy code: opcode u16 LE + format string
for name, va in (("get_armed_weapon", 0x100DA934), ("create_object", 0x100DA984), ("attach_object_to_actor", 0x100DAB00),
                 ("set_object_visibility", 0x100DAB14), ("scale_model", 0x100DAB50), ("set_object_animation", 0x100DAAEC),
                 ("detach_object", 0x100DAB3C), ("destroy_object_with_fade", 0x100DAB28), ("destroy_object", 0x100DABB4),
                 ("play_sound_at", 0x100DA998)):
    r = dll_raw(va)
    out["dllScriptOpcodes"][name] = {"va": hex(va), "opcode": "0x%04X" % struct.unpack_from("<H", dll, r)[0], "format": dll[r + 2:r + 14].split(b"\0")[0].decode()}
json.dump(out, sys.stdout, indent=1)
sys.stdout.write("\n")
