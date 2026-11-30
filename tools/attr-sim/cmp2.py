import json,sys,collections
base=json.load(open(sys.argv[1])); api=json.load(open(sys.argv[2]))
# 以本地基线（当前登记数据）为对照，只看「换身份」带来的变化
def who(b,s): return s if b=='STAFF' else b
tot=collections.defaultdict(lambda:[0.0,0.0]); cov=collections.defaultdict(lambda:[0.0,0.0])
moves=collections.Counter(); site=collections.defaultdict(lambda:[0.0,0.0])
for x,y in zip(base,api):
    c=x[0]; g=x[9]; a=who(x[6],x[7]); b=who(y[6],y[7])
    tot[a][0]+=g; tot[b][1]+=g
    if x[2]=='video' and x[1]: cov[c][0]+=x[10]; cov[c][1]+= x[10] if y[12] else 0
    if a!=b: moves[(c,a,b)]+=g; site[c][0]+=g
    site[c][1]+=g
print('站点 视频花费接口覆盖率:', {c:round(v[1]/v[0]*100,1) for c,v in cov.items() if v[0]})
print('\n归属人 GMV(USD)  上传口径 → 接口口径  差')
for k,v in sorted(tot.items(), key=lambda kv:-kv[1][0]):
    if abs(v[1]-v[0])>=0.5 or v[0]>2000: print(f'{k:10s} {v[0]:12.2f} {v[1]:12.2f} {v[1]-v[0]:+10.2f}')
print('\n站点 变动GMV / 总GMV')
for c,v in sorted(site.items()): print(c, round(v[0],2), round(v[1],2), f'{v[0]/v[1]*100:.1f}%' if v[1] else '')
print('\n最大流向'); 
for k,v in moves.most_common(20): print(round(v,2),k)
