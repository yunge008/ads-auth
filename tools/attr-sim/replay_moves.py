import json, collections
b=json.load(open('base.json')); a=json.load(open('api.json'))
def who(r): return f"{r[5]}" if r[4]=='STAFF' else r[4]
B=collections.defaultdict(lambda: collections.defaultdict(float)); A=collections.defaultdict(lambda: collections.defaultdict(float))
nb=collections.defaultdict(set); na=collections.defaultdict(set); mt=collections.defaultdict(set)
for r in b: B[(r[0],r[1])][who(r)]+=r[8]; nb[(r[0],r[1])].add(r[2])
for r in a: A[(r[0],r[1])][who(r)]+=r[8]; na[(r[0],r[1])].add(r[2]); mt[(r[0],r[1])].add(f"{r[7]}")
flows=collections.defaultdict(float); ex=collections.defaultdict(list)
for k in set(B)|set(A):
    if not k[1]: continue
    ws=set(B[k])|set(A[k])
    for w in ws:
        d=A[k][w]-B[k][w]
        if d>0.01:
            src=max((x for x in ws if B[k][x]-A[k][x]>0.01), key=lambda x:B[k][x]-A[k][x], default='(新增GMV)')
            flows[(k[0],src,w)]+=d; ex[(k[0],src,w)].append((round(d,2),k[1],'/'.join(nb[k]),'/'.join(na[k]),'/'.join(mt[k])))
for f,v in sorted(flows.items(),key=lambda kv:-kv[1]):
    if v<5: continue
    print(f"{f[0]:6s} {f[1]:10s} → {f[2]:10s} {v:9.2f}  VID数 {len(ex[f])}")
    for e in sorted(ex[f],reverse=True)[:3]: print('      ',e)
