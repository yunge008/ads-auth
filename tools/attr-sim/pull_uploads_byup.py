import sys, json; sys.path.insert(0,__import__('os').path.dirname(__file__)); from db import *
tot=json.load(open('tot.json')); out={}
for u in tot:
    out[u['id']]=pull(f"select id::text id, vid, account_name, gmv_usd from ad_upload_agg_nz where upload_id='{u['id']}' and {{cond}}") if u['k'] else []
json.dump(out,open('byup.json','w'),default=str); print(sum(len(v) for v in out.values()))
