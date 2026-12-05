import json, collections
b=json.load(open('base.json')); a=json.load(open('api.json'))
def who(r): return f"{r[5]}({r[6]})" if r[4]=='STAFF' else r[4]
def agg(rows):
    m=collections.defaultdict(lambda:[0.0,0.0,0.0])
    for r in rows:
        m[(r[0],who(r))][0]+=r[8]; m[(r[0],who(r))][1]+=r[9]; m[(r[0],who(r))][2]+=r[10]
    return m
B=agg(b); A=agg(a)
print('合计 GMV 上传', round(sum(v[0] for v in B.values()),2), '接口', round(sum(v[0] for v in A.values()),2))
cs=sorted({k[0] for k in B}|{k[0] for k in A})
out=[]
for c in cs:
    ws=sorted({k[1] for k in B if k[0]==c}|{k[1] for k in A if k[0]==c})
    tb=sum(B[(c,w)][0] for w in ws); ta=sum(A[(c,w)][0] for w in ws)
    print(f"\n== {c}  GMV 上传 {tb:.2f} 接口 {ta:.2f}")
    for w in sorted(ws,key=lambda w:-abs(A[(c,w)][0]-B[(c,w)][0])):
        d=A[(c,w)][0]-B[(c,w)][0]
        out.append([c,w,round(B[(c,w)][0],2),round(A[(c,w)][0],2),round(d,2),round(B[(c,w)][1],2),round(A[(c,w)][1],2)])
        if abs(d)>=1: print(f"   {w:24s} {B[(c,w)][0]:10.2f} → {A[(c,w)][0]:10.2f}  {d:+9.2f}")
json.dump(out,open('person_site.json','w'),ensure_ascii=False)
# 全站点按人
P=collections.defaultdict(lambda:[0.0,0.0])
for r in out: P[r[1]][0]+=r[2]; P[r[1]][1]+=r[3]
print('\n== 全站点按人')
for w,v in sorted(P.items(),key=lambda kv:-abs(kv[1][1]-kv[1][0])):
    if abs(v[1]-v[0])>=1: print(f"   {w:24s} {v[0]:10.2f} → {v[1]:10.2f}  {v[1]-v[0]:+9.2f}")
