import json,collections
for m in ['06','07','08']:
    base=json.load(open(f'base_{m}.json')); api=json.load(open(f'api_{m}.json'))
    c=collections.Counter(); tot=0
    for x,y in zip(base,api):
        tot+=x[9]
        a=x[7] if x[6]=='STAFF' else None; b=y[7] if y[6]=='STAFF' else None
        if a==b: continue
        if a is None: k='新归属(无建联→有)'
        elif b is None: k=f'失去归属·原{x[8]}'
        else: k='换人'
        c[k]+=x[9]
    print(m, '总GMV', round(tot,2), {k:round(v,2) for k,v in c.items()}, '变动合计', round(sum(c.values()),2), f"{sum(c.values())/tot*100:.2f}%")
