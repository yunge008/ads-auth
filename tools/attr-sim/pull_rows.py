import sys, json; sys.path.insert(0,__import__('os').path.dirname(__file__)); from db import *
run=sys.argv[1]; out=sys.argv[2]
rows=pull(f"select id::text id, country, vid, account_name, creative_type, posted_at::text posted_at, posted_at_source, gmv_usd, cost_usd, orders, bucket, staff, role, match_type, handover_applied from attribution_run_rows where run_id='{run}' and {{cond}}", idcol='id')
json.dump(rows, open(out,'w'))
print(len(rows))
