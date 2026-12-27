-- 历史月份：18 个与飞书对不上的，按接口数锁定 15 个并删明细；MX-AR 2025-07～09 留着继续查（负责人 12-27）。
-- 差异原因见 docs/FIN_PANEL.md「补拉结果」。不改飞书。可重复跑：已锁定的跳过。
set statement_timeout = '5min';
update public.fin_hist_facts set verdict = 'ok', tries = 0,
    check_doc = check_doc || jsonb_build_object('accepted', '负责人 2026-12-27：按接口数锁定')
  where verdict = 'keep' and locked_at is null and doc is not null
    and (site, ym) in (('MX-AR','2026-03'),('MX-AR','2026-04'),('MX-AR','2026-07'),
      ('MX-NE','2026-03'),('MX-NE','2026-04'),('MX-NE','2026-05'),('MX-NE','2026-06'),('MX-NE','2026-07'),
      ('MX-SJ','2025-09'),('MX-SJ','2026-07'),('PH','2025-03'),('SG','2026-04'),('SG','2026-05'),('US','2025-11'),('US','2026-07'));
do $$ declare r record; begin
  for r in select site, ym from public.fin_hist_facts where check_doc ? 'accepted' and verdict = 'ok' and locked_at is null order by ym desc, site loop
    perform public.fin_hist_lock_one(r.site, r.ym);
  end loop;
end $$;
-- 应返回 locked = 15、still_open = 3
select count(*) filter (where check_doc ? 'accepted' and locked_at is not null) as locked,
  count(*) filter (where locked_at is null) as still_open from public.fin_hist_facts;
