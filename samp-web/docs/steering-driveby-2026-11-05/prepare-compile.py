#!/usr/bin/env python3
"""Compile the proposed steering fixture (adds only /sdon, /sdoff and the [sdshot] oracle line) in running omp-server; never install or restart it."""
import hashlib, json, pathlib, shutil, subprocess, sys
root=pathlib.Path(__file__).resolve().parents[3]
dossier=pathlib.Path(__file__).resolve().parent
fixture=dossier/'fixture'
source=fixture/'derby-steering-proposed.pwn'
active=root/'omp-server/gamemodes/derby.pwn'
active_amx=root/'omp-server/gamemodes/derby.amx'
temp=root/'omp-server/gamemodes/steering-proof-temp.pwn'
temp_amx=root/'omp-server/gamemodes/steering-proof-temp.amx'
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
assert sha(active)=='ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65'
assert sha(active_amx)=='39693c4bacaa12677648b3b0afd182b305092a4468822b4c7c2039d04ddbb927'
assert sha(source)=='8d4eda1890e1d8db2d28a80b04f79fe23a8ea071e5ce575cdccc81b97f10f83a'
assert not temp.exists() and not temp_amx.exists()
assert not (fixture/'compile.log').exists() and not (fixture/'compiled.json').exists()
shutil.copyfile(source,temp)
cmd=['docker','exec','omp-server','sh','-c','cd /opt/open.mp && LD_LIBRARY_PATH=/opt/open.mp/qawno ./qawno/pawncc gamemodes/steering-proof-temp.pwn -i./qawno/include -ogamemodes/steering-proof-temp.amx']
r=subprocess.run(cmd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,check=False)
log=fixture/'compile.log';log.write_text('Command: '+repr(cmd)+'\nExit code: '+str(r.returncode)+'\n'+r.stdout)
if r.returncode or not temp_amx.is_file():
 print('Compilation failed; log and temporary source retained:',log);sys.exit(1)
shutil.copyfile(temp_amx,fixture/'derby-steering-proposed.amx')
result={'compilerExitCode':r.returncode,'sourceSha256':sha(source),'amxSha256':sha(temp_amx),'compileLogSha256':sha(log),'activeSourceBefore':sha(active),'activeAmxBefore':sha(active_amx)}
assert result['activeSourceBefore']=='ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65'
assert result['activeAmxBefore']=='39693c4bacaa12677648b3b0afd182b305092a4468822b4c7c2039d04ddbb927'
(fixture/'compiled.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result,indent=2));print('Compiled only; active fixture and server not changed. Temporary steering-proof-temp.* retained for the coordinator to remove.')
