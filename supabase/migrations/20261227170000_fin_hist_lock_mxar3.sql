-- MX-AR 2025-07～09：接口与负责人上传的 TikTok 财务表逐单一致，飞书偏低 → 按接口数锁定并删库内明细。
-- 不改飞书。可重复跑：已锁定的跳过。跑之前这 3 个月的明细一直保留。
set statement_timeout = '5min';
update public.fin_hist_facts set verdict = 'ok', tries = 0,
    check_doc = check_doc || jsonb_build_object('accepted', '负责人 2026-12-27：与 TikTok 财务表逐单一致，按接口数锁定')
  where verdict = 'keep' and locked_at is null and doc is not null
    and site = 'MX-AR' and ym in ('2025-07','2025-08','2025-09');
do $$ declare r record; begin
  for r in select site, ym from public.fin_hist_facts
    where site = 'MX-AR' and ym in ('2025-07','2025-08','2025-09') and verdict = 'ok' and locked_at is null order by ym loop
    perform public.fin_hist_lock_one(r.site, r.ym);
  end loop;
end $$;
-- 应返回 locked = 3、still_open = 0
select count(*) filter (where site = 'MX-AR' and ym in ('2025-07','2025-08','2025-09') and locked_at is not null) as locked,
  count(*) filter (where locked_at is null) as still_open from public.fin_hist_facts;
