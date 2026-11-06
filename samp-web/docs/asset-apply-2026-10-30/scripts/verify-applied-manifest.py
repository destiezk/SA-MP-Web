import json,sys,zipfile,hashlib,zlib
D='/Users/roman/Downloads/SA webasm/'
OPENSA=D+'opensa-main/static/games/original-extend-0.2.0/'
pkgdir=D+'samp-web/docs/asset-package-prep-2026-10-23/staged/'
before=json.load(open(D+'samp-web/docs/asset-apply-2026-10-30/rollback/manifest.before.json'))
after=json.load(open(OPENSA+'manifest.json'))
pkgs=sys.argv[1:]  # staged dirs
expected={}
for p in pkgs:
    import os
    for f in os.listdir(pkgdir+p+'/raw'):
        expected[f]=hashlib.sha256(open(pkgdir+p+'/raw/'+f,'rb').read()).hexdigest()
# manifest diff
assert after['game']==before['game'] and after['version']==before['version']
newent={k for k in after['entries'] if k not in before['entries']}
changed=[k for k in before['entries'] if after['entries'].get(k)!=before['entries'][k]]
print('new entries',len(newent),'changed/removed old entries',len(changed))
oldchunks={g:[c['file'] for c in v] for g,v in before['chunks'].items()}
for g in after['chunks']:
    n=[c['file'] for c in after['chunks'][g]]
    assert n[:len(oldchunks[g])]==oldchunks[g],g
    print(g,'old',len(oldchunks[g]),'new',len(n)-len(oldchunks[g]), [ (c['file'],c['bytes'],c['entries']) for c in after['chunks'][g][len(oldchunks[g]):]])
print('new==expected names',newent==set(expected) or (newent<=set(expected), set(expected)-newent))
bad=0
for k in newent:
    e=after['entries'][k]
    z=zipfile.ZipFile(OPENSA+e['chunk'])
    b=z.read(k)
    if hashlib.sha256(b).hexdigest()!=expected.get(k) or zlib.crc32(b)!=e['crc'] or len(b)!=e['size']:
        bad+=1;print('MISMATCH',k)
    # offset check: raw data slice
    raw=open(OPENSA+e['chunk'],'rb').read()[e['offset']:e['offset']+e['bytes']]
    if e['method']==0: assert raw==b
    else: assert zlib.decompress(raw,-15)==b
print('byte-verified',len(newent)-bad,'bad',bad)
