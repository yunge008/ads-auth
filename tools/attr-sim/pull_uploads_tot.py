import sys, json; sys.path.insert(0,__import__('os').path.dirname(__file__)); from db import *
M=sys.argv[1] if len(sys.argv)>1 else '2026-11'
ups=q(f"select id::text id,country,source,file_name,period_start::text ps,period_end::text pe,row_count,total_cost,total_revenue from ad_uploads where month='{M}' order by country,source,file_name")
res=[]
for u in ups:
    t=q(f"select count(*) k, round(sum(cost),2) cost, round(sum(gross_revenue),2) gmv, sum(orders) orders, round(sum(cost_usd),2) cu, round(sum(gmv_usd),2) gu, count(*) filter (where vid is null or vid='') novid, round(sum(gross_revenue) filter (where vid is null or vid=''),2) novid_gmv from ad_upload_agg_nz where upload_id='{u['id']}'")[0]
    u.update(t); res.append(u); print(json.dumps(u,ensure_ascii=False,default=str))
json.dump(res,open('tot.json','w'),default=str)
