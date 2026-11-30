# 汇总「接口对账」批次报告：python3 recon_summary.py [起始时间，默认 6 小时内]
import sys, os, json; sys.path.insert(0, os.path.dirname(__file__)); from db import *
since = sys.argv[1] if len(sys.argv) > 1 else "now()-interval '6 hours'"
bs = q(f"""select id::text id, country, month, status, reconciled_at is not null rec,
  report->'totals' tot, (report->'keys') - 'only_api' - 'only_upload' - 'amount_diff' ks,
  (report->'keys'->'only_api') - 'top' oa, (report->'keys'->'only_upload') - 'top' ou, (report->'keys'->'amount_diff') - 'top' ad,
  report->'alignment'->'campaign_residuals' res, (report->'alignment'->'below_api_precision') - 'samples' bp,
  (select jsonb_agg(jsonb_build_object('n',u->>'file_name','tr',u->'truncated_100k','ex',u->'excluded','pa',u->'paired_advertiser')) from jsonb_array_elements(report->'uploads') u) ups,
  (select jsonb_agg(jsonb_build_object('n',a->>'name','s',a->>'status','e',left(a->>'error',80),'c',a->'material_level'->'cost')) from jsonb_array_elements(report->'api_internal') a) advs,
  report->'excluded_upload_totals' exu
  from gmv_max_material_batches where started_at > {since} and triggered_by is distinct from 'probe:batch_performance' and reconciled_at is not null order by country, month, started_at""")
last = {}
for b in bs: last[(b['country'], b['month'])] = b
for (c, m), b in sorted(last.items()):
    t = b['tot'] or {}; a = t.get('api', {}); u = t.get('upload', {})
    d = lambda k: round((a.get(k) or 0) - (u.get(k) or 0), 2)
    print(f"{c:6s} {m}  花费 接口 {a.get('cost')} / 上传 {u.get('cost')} 差 {d('cost')} | GMV 差 {d('gross_revenue')} | 订单 {a.get('orders')} / {u.get('orders')}")
    print(f"   键 一致 {b['ks'].get('matched') if b['ks'] else None}/{b['ks'].get('total') if b['ks'] else None}  仅接口 {b['oa']}  仅上传 {b['ou']}  金额差 {b['ad']}")
    print(f"   上传 {b['ups']}  排除 {b['exu']}")
    print(f"   户 {b['advs']}")
