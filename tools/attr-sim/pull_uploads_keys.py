import sys, json; sys.path.insert(0,__import__('os').path.dirname(__file__)); from db import *
tot=json.load(open('tot.json'))
out={}
for u in tot:
    if not u['k']: continue
    rows=pull(f"select id::text id, vid, product_id, account_name, creative_type, posted_at::text posted_at, cost, gross_revenue gmv, orders from ad_upload_agg_nz where upload_id='{u['id']}' and {{cond}}")
    out.setdefault(u['country'],{}).setdefault(u['source'],[]).extend(rows)
    print(u['country'],u['source'],len(rows),flush=True)
json.dump(out,open('keys.json','w'),default=str)
