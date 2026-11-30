import sys, json; sys.path.insert(0,__import__('os').path.dirname(__file__)); from db import *
T={
 'staff_vid_map':"select id, country, staff_name, vid, source_type from staff_vid_map where {cond}",
 'creator_registry':"select id, vid, staff_name, role, register_date::text register_date, country, nickname_norm, handle_norm, sample_date::text sample_date from creator_registry where {cond}",
 'creator_ownership':"select id, key_type, match_key, owner_bd, country from creator_ownership where {cond}",
 'creator_alias':"select id, alias_norm, bd_name, country, source from creator_alias where {cond}",
 'site_handovers':"select id, country, from_bd, to_bd, handover_date::text handover_date from site_handovers where {cond}",
 'staff_site_permissions':"select id, staff_name, country, start_date::text start_date, end_date::text end_date from staff_site_permissions where {cond}",
 'attribution_review':"select id, review_key, manual_bd from attribution_review where manual_bd is not null and {cond}",
}
out={}
for t,s in T.items():
    out[t]=pull(s, idcol='id'); print(t, len(out[t]), flush=True)
json.dump(out, open('ctx.json','w'))
