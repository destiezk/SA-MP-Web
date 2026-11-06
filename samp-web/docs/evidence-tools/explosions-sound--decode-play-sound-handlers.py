#!/usr/bin/env python3
"""Read-only: for every SA-MP PlayerPlaySound id 1001..1189 find what the user's gta_sa.exe does in
`CAEScriptAudioEntity::ProcessMissionAudioEvent` (0x4ECCF0). Nothing is executed; the exe is only disassembled with
`objdump -d -M intel`. The function is a compiled switch (binary compare tree on `ebx` = event id, then `sub ebx, base` +
`jmp [4*ebx + table]` jump tables); this script walks that tree CONCRETELY for each id (it simulates only
`cmp ebx, imm`, `sub ebx, imm`, `lea eax, [ebx +- imm]`, conditional/unconditional jumps and the jump-table load), then
follows straight-line code (through unconditional jumps) to the first `call` and prints the constant `push` arguments.

Known callees (gta-reversed addresses): 0x4EC550 PlayResidentSoundEvent(slot, bank, sfx, event, posn, physical, vol, speed,
playPosn, maxDist) — pushes appear in REVERSE order (last pushed = first parameter); 0x506EA0 CAudioEngine::
ReportFrontendAudioEvent(event, vol, speed); 0x4EC6D0 PlayMissionBankSound (per-mission SCRIPT bank slots);
0x506F40 ReportWeaponEvent; 0x4D6D50 CAEAmbienceTrackManager::PlayAmbienceTrack/PlaySpecialMissionAmbienceTrack.
The exe is HOODLUM-protected: some `push imm32` are replaced by a thunk (`jmp 0x405ba1` -> `mov esi,[0x15607f8];
sbb esi,[0x156491c]`); `thunk_value()` evaluates it from the file image (it yields 143 = GENRL WEAPONS bank).
Usage: python3 -I decode-play-sound-handlers.py > play-sound-handlers.txt"""
import re, struct, subprocess, sys
EXE = "/Users/roman/Downloads/SA webasm/GTA San Andreas/gta_sa.exe"
LO, HI = 0x4ECCF0, 0x4EEA00
text = subprocess.run(["objdump", "-d", "-M", "intel", f"--start-address={LO:#x}", f"--stop-address={HI:#x}", EXE],
                      capture_output=True, text=True, check=True).stdout
ins, order = {}, []
for ln in text.splitlines():
    m = re.match(r"\s*([0-9a-f]+):\s+(?:[0-9a-f]{2} )+\s*\t(.*)", ln)
    if m:
        a = int(m.group(1), 16); ins[a] = m.group(2).strip(); order.append(a)
nxt = {order[i]: order[i + 1] for i in range(len(order) - 1)}
exe = open(EXE, "rb").read()
pe = struct.unpack_from("<I", exe, 0x3C)[0]
nsec = struct.unpack_from("<H", exe, pe + 6)[0]; opt = struct.unpack_from("<H", exe, pe + 20)[0]
base = struct.unpack_from("<I", exe, pe + 24 + 28)[0]
secs = [struct.unpack_from("<8sIIII", exe, pe + 24 + opt + i * 40) for i in range(nsec)]
def rd(va, n=4):
    for _, vs, rva, rs, ro in secs:
        if base + rva <= va < base + rva + max(vs, rs):
            return exe[ro + va - base - rva: ro + va - base - rva + n]
def thunk_value(): return (struct.unpack("<I", rd(0x15607F8))[0] - struct.unpack("<I", rd(0x156491C))[0]) & 0xFFFFFFFF
num = lambda s: int(s, 16) if s.lstrip("-").startswith("0x") else int(s)
def walk(x):
    a, regs, flags = 0x4ECCFE, {"ebx": x}, None
    for _ in range(400):
        t = ins.get(a)
        if t is None: return a
        m = re.match(r"cmp\s+ebx, (-?(?:0x)?[0-9a-f]+)$", t)
        if m: flags = (regs["ebx"], num(m.group(1))); a = nxt[a]; continue
        m = re.match(r"cmp\s+eax, (-?(?:0x)?[0-9a-f]+)$", t)
        if m: flags = (regs["eax"], num(m.group(1))); a = nxt[a]; continue
        m = re.match(r"sub\s+ebx, (0x[0-9a-f]+)$", t)
        if m: regs["ebx"] -= num(m.group(1)); a = nxt[a]; continue
        m = re.match(r"lea\s+eax, \[ebx ([+-]) (0x[0-9a-f]+)\]", t)
        if m: regs["eax"] = regs["ebx"] + (num(m.group(2)) if m.group(1) == "+" else -num(m.group(2))); a = nxt[a]; continue
        if re.match(r"mov\s+(esi|edi|ecx), (esi|edi|ecx|eax|ebx)$", t): a = nxt[a]; continue
        op = t.split()[0]
        if op in ("je", "jne", "jg", "jge", "jl", "jle", "ja", "jae", "jb", "jbe"):
            l, r = flags; lu, ru = l & 0xFFFFFFFF, r & 0xFFFFFFFF
            c = {"je": l == r, "jne": l != r, "jg": l > r, "jge": l >= r, "jl": l < r, "jle": l <= r,
                 "ja": lu > ru, "jae": lu >= ru, "jb": lu < ru, "jbe": lu <= ru}[op]
            a = int(t.split()[1], 16) if c else nxt[a]; continue
        m = re.match(r"jmp\s+dword ptr \[4\*(eax|ebx) \+ (0x[0-9a-f]+)\]", t)
        if m: a = struct.unpack_from("<I", rd(num(m.group(2)) + 4 * regs[m.group(1)]))[0]; continue
        m = re.match(r"jmp\s+0x([0-9a-f]+)", t)
        if m: a = int(m.group(1), 16); continue
        return a
    return a
FN = {0x4EC550: "Resident", 0x506EA0: "Frontend", 0x4EC6D0: "MissionBank", 0x506F40: "WeaponEvent", 0x4D6D50: "AmbienceTrack"}
def handler(x):
    """Straight-line follow from the handler entry; returns [(callee, pushes_before_it)] up to `ret` or a conditional jump."""
    a, pushes, calls = walk(x), [], []
    for _ in range(120):
        t = ins.get(a)
        if t is None: break
        if re.match(r"push\s", t): pushes.append(t.split(None, 1)[1])
        m = re.match(r"jmp\s+0x([0-9a-f]+)", t)
        if m:
            if int(m.group(1), 16) == 0x405BA1:  # HOODLUM thunk = `push <bank>; jmp 0x4EE652` (read by hand, see header)
                pushes.append(str(thunk_value())); a = 0x4EE652; continue
            a = int(m.group(1), 16); continue
        m = re.match(r"call\s+0x([0-9a-f]+)", t)
        if m: calls.append((int(m.group(1), 16), pushes)); pushes = []
        elif t.startswith("ret") or t.split()[0] in ("je", "jne", "jg", "jge", "jl", "jle", "ja", "jae", "jb", "jbe"): break
        a = nxt.get(a, a + 1)
    return calls
print(f"exe sha256 / handler range {LO:#x}-{HI:#x}; HOODLUM push-thunk value = {thunk_value()}")
print("id: call(pushes in push order; Resident params read right-to-left) ; ... one entry per call in the handler")
for x in range(1001, 1190):
    calls = handler(x)
    shown = [f"{FN.get(c, hex(c))}{p}" for c, p in calls]
    print(f"{x}: " + (" ; ".join(shown) if shown else "(no call: bare return / guarded)"))
