import sys, json; sys.path.insert(0,__import__('os').path.dirname(__file__)); from db import *
bs=q("select id::text id, country, month from gmv_max_material_batches where triggered_by='probe:batch_performance' order by started_at")
ident={}; stat={}
for b in bs:
    rows=[]
    for off in range(0,10000,2000):
        part=q(f"select r from gmv_max_material_batches, jsonb_array_elements(fields->'probe_batch'->'rows') with ordinality as t(r,i) where id='{b['id']}' and i>{off} and i<={off+2000}")
        rows+=part
        if len(part)<2000: break
    for x in rows:
        r=x['r']
        if not r.get('returned'): continue
        ident.setdefault(b['month'],{})[f"{b['country']}|{r['vid']}"]={'username':r.get('username'),'api_post':r.get('api_post'),'names':r.get('names'),'cost':r.get('cost')}
    print(b['country'],b['month'],len(rows),flush=True)
for m,d in ident.items(): json.dump(d, open(f'ident_{m}.json','w')); print(m,len(d))
