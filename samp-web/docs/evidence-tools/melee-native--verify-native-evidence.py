from pathlib import Path
import hashlib,json,struct,subprocess
ROOT=Path(__file__).resolve().parents[3]
OUT=Path(__file__).resolve().parent
exe=ROOT/'GTA San Andreas/gta_sa.exe'
b=exe.read_bytes()
assert hashlib.sha256(b).hexdigest()=='a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26'
pe=struct.unpack_from('<I',b,60)[0];op=pe+24;sz=struct.unpack_from('<H',b,pe+20)[0];n=struct.unpack_from('<H',b,pe+6)[0];base=struct.unpack_from('<I',b,op+28)[0]
secs=[struct.unpack_from('<8sIIII',b,op+sz+40*i) for i in range(n)]
def rd(va,n):
 for _,_,v,s,p in secs:
  if v<=va-base and va-base+n<=v+s:return b[p+va-base-v:p+va-base-v+n]
 raise ValueError(hex(va))
def f32(v):return struct.unpack('<f',struct.pack('<f',v))[0]
# Exact operand bytes establish which field/constant is loaded and where the result is stored.
assert rd(0x5bf1c4,4).hex()=='d9442420'
assert rd(0x5bf1c8,6).hex()=='d80d108f8500'
assert rd(0x5bf1dc,6).hex()=='d999d870c100'
assert rd(0x858f10,4).hex()=='8988083d'
# Native branches: current > hit, then current - dt <= hit; no half-clip operation.
assert rd(0x629dfc,7).hex()=='d94220d85c8f08'
assert rd(0x629e0e,10).hex()=='d94228d86a20d85c8f08'
factor=struct.unpack('<f',rd(0x858f10,4))[0]
ranges=[('load-melee-data-complete',0x5bedc0,0x5bf328),('fight-process-complete',0x629920,0x62a093),('strike-damage-complete',0x61c740,0x61c7e4),('fight-hit-ped-complete',0x61cba0,0x61d0a9),('fight-strike-complete',0x6240b0,0x62470a)]
rows=[]
for name,start,end in ranges:
 dest=OUT/'private'/(name+'.txt')
 with dest.open('w') as f:subprocess.run(['objdump','-d',f'--start-address={hex(start)}',f'--stop-address={hex(end)}',str(exe)],stdout=f,check=True)
 rows.append({'name':name,'start':hex(start),'endExclusive':hex(end),'bytes':end-start,'sha256':hashlib.sha256(rd(start,end-start)).hexdigest()})
# Negative controls: neither a 1/60 or half-clip constant nor a different destination is accepted.
controls={'wrongFactorRejected':struct.pack('<f',1/60)!=rd(0x858f10,4),'wrongFieldRejected':rd(0x5bf1dc,6)!=bytes.fromhex('d999ec70c100')}
assert all(controls.values())
result={'executableSha256':hashlib.sha256(b).hexdigest(),'ranges':rows,'factor':factor,'authoredHits':[{'frame':x,'storedSeconds':f32(f32(x)*factor)} for x in [5,8,10,10.5]],'negativeControls':controls,'scope':'Exact binary operand/constants and full function-range archive; not whole-file reconstruction or dynamic native gameplay acceptance'}
(OUT/'native-evidence.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2))
