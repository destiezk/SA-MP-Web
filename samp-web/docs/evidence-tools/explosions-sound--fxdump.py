#!/usr/bin/env python3
"""Read-only: dump the emitter prims of named systems in the user's models/effects.fxp (text) with every keyframed track
(`<info>.<channel>` -> [(time, value)]). Times: emission infos (emrate/emlife/emspeed/emangle/emsize/emdir) are in SECONDS of
system time (gta-reversed FxInfoEmRate::GetValue samples at the raw system time); particle infos (size/colour*/force/friction/
rotspeed/wind, TIMEMODEPRT 1) are the particle age 0..1.
Usage: python3 -I fxdump.py explosion_small explosion_medium ... > fxp-explosion-systems.txt"""
import re,sys
t=open('/Users/roman/Downloads/SA webasm/GTA San Andreas/models/effects.fxp').read().replace('\r','').split('\n')
cur=None;prim=None;info=None;chan=None;pt=None
out={}
for ln in t:
    s=ln.strip()
    if s.startswith('FILENAME:'): cur=None; prim=None; info=None; continue
    if s.startswith('NAME:') and cur is None:
        cur=s[5:].strip(); out[cur]={'prims':[]}; continue
    if cur is None: continue
    if s.startswith('LENGTH:') and 'len' not in out[cur]: out[cur]['len']=s[7:].strip()
    if s.startswith('PLAYMODE'): out[cur]['pm']=s.split()[1]
    if s.startswith('FX_PRIM_BASE_DATA'): prim={'tracks':{}} ; out[cur]['prims'].append(prim); chan=None; info=None; continue
    if prim is not None and s.startswith('NAME:') and 'name' not in prim: prim['name']=s[5:].strip(); continue
    if prim is not None and s.startswith('TEXTURE:'): prim['tex']=s.split()[1]
    if prim is not None and s.startswith('DSTBLENDID'): prim['dst']=s.split()[1]
    m=re.match(r'FX_INFO_(\w+)_DATA',s)
    if m: info=m.group(1).lower(); chan=None; continue
    if info and re.match(r'^[A-Z0-9]+:$',s) and s not in('LOOPED:',): chan=s[:-1].lower(); continue
    if s.startswith('TIME:'): pt=float(s.split()[1]); continue
    if s.startswith('VAL:') and info and prim is not None:
        prim['tracks'].setdefault(f'{info}.{chan}',[]).append((pt,float(s.split()[1])))
for n in sys.argv[1:]:
    s=out[n]; print(n, 'len',s.get('len'), 'playmode',s.get('pm'))
    for p in s['prims']:
        tr=p['tracks']
        print('  ',p.get('name'),p.get('tex'),'dst',p.get('dst'))
        for k in sorted(tr): print('      ',k,tr[k])
