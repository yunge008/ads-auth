-- 店铺「商品表现」1228.840：广告费不丢——近 30 天没成交的 listing，花费在它现有 SKU 里均分（负责人 2026-12-28）
-- 换读数函数 + 首次补数放慢；在 20261228120000 之后跑，数据库恢复正常后再跑。口径见 docs/PRODUCT_REPORT.md
create or replace function public.prod_day_read(p_site text, p_from date, p_to date, p_money boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  with t as materialized (
    select * from public.prod_day where site = p_site and d between p_from and p_to and (p_money or n > 0)
  ), k as materialized (
    -- 商品、仓库名各只传一次，行里放序号（一个站点两个月约 2 万行）
    select q.*, row_number() over (order by pid, sku_id, seller, name) - 1 as i from (select distinct pid, sku_id, seller, name from t) q
  ), h as materialized (
    select q.wh, row_number() over (order by wh) - 1 as i from (select distinct jsonb_object_keys(w) as wh from t where p_money and w is not null) q
  ), c as materialized (
    -- 有广告费、但往前 30 天没成交的 listing：带上现有 SKU，广告费在这些 SKU 里均分
    select s.product_id, jsonb_agg(coalesce(nullif(s.seller_sku, ''), nullif(s.variant, ''), s.sku_id) order by s.sku_order, s.sku_id) as names
    from (select x.*, max(x.api_seen_at) over (partition by x.product_id) as seen from public.sku_catalog x
          where x.country = p_site and x.product_id in (
            select v.pid from (select t.pid, t.ad, sum(t.g) over (partition by t.pid order by t.d range between interval '29 days' preceding and current row) as g30
                               from t where p_money and t.sku_id = '' and t.pid <> '') v
            where v.ad > 0 and v.g30 <= 0)) s
    where s.seen is null or s.api_seen_at >= s.seen - interval '2 days'  -- 已从 listing 删掉的变体不分
    group by 1
  )
  select jsonb_build_object(
    'skus', coalesce((select jsonb_object_agg(product_id, names) from c), '{}'::jsonb),
    'min', (select min(d) from public.prod_day where site = p_site),
    'max', (select max(d) from public.prod_day where site = p_site and pid = '' and n > 0),
    'at', (select max(refreshed_at) from public.fin_month_facts where site = p_site and ym <> 'pending'),
    'keys', coalesce((select jsonb_agg(jsonb_build_array(pid, sku_id, seller, name) order by i) from k), '[]'::jsonb),
    'whs', coalesce((select jsonb_agg(wh order by i) from h), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(case when p_money
        then jsonb_build_array(t.d - p_from, k.i, n, b, a, r, ns, sn, sns, trim_scale(g), trim_scale(s), trim_scale(fg), trim_scale(fr), trim_scale(ss), trim_scale(ad), trim_scale(ux),
          (select jsonb_agg(jsonb_build_array(h.i, e.value->0, e.value->1, e.value->2, e.value->3)) from jsonb_each(t.w) e join h on h.wh = e.key))
        else jsonb_build_array(t.d - p_from, k.i, n, b, a, r) end)
      from t join k using (pid, sku_id, seller, name)), '[]'::jsonb),
    'titles', coalesce((select jsonb_object_agg(product_id, t) from (
        select c.product_id, max(c.product_name) as t from public.sku_catalog c
        where c.country = p_site and c.product_id in (select pid from k where pid <> '')
        group by 1) q where t is not null), '{}'::jsonb))
$$;
revoke all on function public.prod_day_read(text, date, date, boolean) from public, anon, authenticated;
grant execute on function public.prod_day_read(text, date, date, boolean) to service_role;


-- AI 只读通道能核对本表（上一份只给了 grant，表开了 RLS 读不到行）
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'ai_reader') then
    drop policy if exists ai_reader_select on public.prod_day;
    create policy ai_reader_select on public.prod_day for select to ai_reader using (true);
  end if;
end $$;

-- 首次补数放慢：原来每分钟一轮、一轮多个月，12-28 数据库无响应。改为每 3 分钟只补 1 个 站点×月，库忙时跳过
create or replace function public.prod_day_init()
returns int language plpgsql security definer set search_path = '' set work_mem = '32MB' as $$
declare r record;
begin
  if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and state = 'active' and backend_type = 'client backend' and query_start < now() - interval '10 seconds') then return -1; end if;
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return -1; end if;
  select m.site, m.ym into r from public.fin_month_facts m join public.fin_shops s on s.site = m.site and s.enabled
  where m.ym >= '2026-08' and m.ym <> 'pending' and m.locked_at is null
    and (m.doc#>>'{orders,orders}')::int > 0
    and not exists (select 1 from public.prod_day p where p.site = m.site and p.d >= (m.ym || '-01')::date and p.d < (m.ym || '-01')::date + interval '1 month' and p.pid = '')
  order by m.ym desc, random() limit 1;  -- 同月随机：某站超时不会一直卡住后面的
  if not found then return 0; end if;
  perform public.fin_refresh_month(r.site, r.ym);
  return 1;
end $$;
revoke all on function public.prod_day_init() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'prod-day-init') then perform cron.unschedule('prod-day-init'); end if;
  perform cron.schedule('prod-day-init', '*/3 * * * *', format(
    $j$set statement_timeout = '150s'; select case when now() > %L::timestamptz then cron.unschedule('prod-day-init') when public.prod_day_init() = 0 then cron.unschedule('prod-day-init') end$j$,
    now() + interval '5 hours'));
end $$;

-- 应返回 1 行：已补的 站点×月 数（补完 = 55），init_active = true
select (select count(distinct (site, date_trunc('month', d))) from public.prod_day where pid = '' and n > 0) as done, (select active from cron.job where jobname = 'prod-day-init') as init_active;
-- 回退：select cron.unschedule('prod-day-init'); 再重跑 20261228120000 里 prod_day_read 的定义
