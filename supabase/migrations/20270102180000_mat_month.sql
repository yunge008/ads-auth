-- 达人出单 · 月度视图 / 混剪登记 / 自然广告拆分（负责人 2027-01-02 批准，取代飞书「素材表现表」）
-- 1) mat_month：站点 × 月 × 视频 × 商品 的订单 / GMV / 花费（美分），不含商品卡。
--    2025-04～12 由页面「设置 → 导入飞书历史」写入；2026-01～10 取归因上传表（READY）；2026-11 起取 co_daily。
--    每天新加坡 08:56 只重算当月，每月 1～5 号顺带重算上月（在已唤醒窗口内，不调外部接口）。
-- 2) mat_vid：视频 → 达人（ck = 归并键：用户名优先；只有昵称时，昵称在同站点唯一对应一个用户名才归到该用户名）。
-- 3) mat_pid：商品 → 货号，取 SKU匹配表 里该商品的第一行（变更：原页面取出现次数最多的货号；
--    例 1737036679742916598 原显示 AR804，飞书素材表现表与第一行都是 AR807）。包装后缀 +B2 / +B4 去掉；含两个货号写成 AR402+AR406。
-- 4) mat_mix：混剪登记（删除只打标记，可恢复）。
-- 只给服务端路由（service role）用。回退：select cron.unschedule('mat-month-daily');
--   drop function public.mat_daily(), public.mat_refresh(int), public.mat_pid_refresh(), public.mat_month_query(text,text,int,int,text[],text,text,text,text,int,text,int,int), public.mat_split(date,date), public.mat_specs(text,text,date,date), public.mat_mix_list(), public.mat_pid_map(bigint[]), public.mat_posted(bigint[]), public.mat_ck_refresh(), public.mat_import_rows(jsonb,boolean), public.mat_codes(text);
--   drop table public.mat_month, public.mat_vid, public.mat_pid;  -- mat_mix 是人工登记，别删

create table if not exists public.mat_month (
  month int not null,            -- 202612
  country text not null,
  vid bigint not null,
  spu bigint not null,
  o int not null default 0,
  g int not null default 0,      -- GMV 美分
  c int not null default 0,      -- 花费美分
  primary key (month, country, vid, spu)
);
create table if not exists public.mat_vid (
  vid bigint primary key,
  country text not null,
  handle text,
  nick text,
  posted date,
  ck text not null
);
create index if not exists mat_vid_ck on public.mat_vid (country, ck);
create table if not exists public.mat_pid (spu bigint primary key, sku text not null);
create table if not exists public.mat_mix (
  id bigint generated always as identity primary key,
  vid bigint not null,
  site text not null,
  account text not null,
  person text,
  mixed_on date,
  out_vid text,
  created_by text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by text,
  unique (vid, site, account)
);
do $$ declare t text; begin
  foreach t in array array['mat_month','mat_vid','mat_pid','mat_mix'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- 'AR402+406' → 'AR402+AR406'；'AR333-A+B2' → 'AR333'；没有货号 → null
create or replace function public.mat_codes(s text) returns text language sql immutable set search_path = public as $$
  select string_agg(k, '+' order by n) from (
    select m[1] k, min(ord) n
    from regexp_matches(regexp_replace(upper(coalesce(s, '')), '([+-])(\d{3,4})(?=[+-]|$)', '\1AR\2', 'g'), '\m((?:AR|NE)\d{3,4})', 'g') with ordinality t(m, ord)
    group by 1) x
$$;

create or replace function public.mat_pid_refresh() returns int language plpgsql set search_path = public as $$
declare n int;
begin
  insert into mat_pid (spu, sku)
  select distinct on (product_id) product_id::bigint, k
  from (select product_id, mat_codes(merchant_sku) k, row_no, created_at, merchant_sku from sku_product_map where product_id ~ '^\d{1,19}$') x
  where k is not null
  order by product_id, row_no nulls last, created_at, merchant_sku
  on conflict (spu) do update set sku = excluded.sku where mat_pid.sku is distinct from excluded.sku;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.mat_refresh(p_month int) returns jsonb language plpgsql set search_path = public set statement_timeout = '120s' set work_mem = '32MB' as $$
declare d0 date := to_date(p_month::text, 'YYYYMM'); n_row int; n_del int; n_vid int;
begin
  if p_month < 202601 then raise exception '2025 年由飞书导入，不在这里重算'; end if;
  create temp table if not exists _ms (country text, vid bigint, spu bigint, o int, g int, c int, nick text, posted date);
  truncate _ms;
  if p_month >= 202611 then
    insert into _ms
    select country, vid, spu, sum(orders), sum(gmv_c), sum(cost_c), null, null
    from co_daily where stat_date >= d0 and stat_date < d0 + interval '1 month' and vid > 0
    group by 1, 2, 3 having sum(orders) <> 0 or sum(gmv_c) <> 0 or sum(cost_c) <> 0;
  else
    insert into _ms
    select a.country, a.vid::bigint, case when a.product_id ~ '^\d{1,19}$' then a.product_id::bigint else 0 end,
           sum(a.orders), round(sum(a.gmv_usd) * 100), round(sum(a.cost_usd) * 100),
           (array_agg(nullif(btrim(a.account_name), '') order by a.orders desc))[1], min((a.posted_at at time zone 'Asia/Singapore')::date)
    from ad_upload_agg_nz a join ad_uploads u on u.id = a.upload_id and u.status = 'READY'
    where a.month = to_char(d0, 'YYYY-MM') and a.vid ~ '^[1-9]\d{5,18}$'
    group by 1, 2, 3 having sum(a.orders) <> 0 or sum(a.gmv_usd) <> 0 or sum(a.cost_usd) <> 0;
  end if;
  if not exists (select 1 from _ms) then return jsonb_build_object('month', p_month, 'rows', 0, 'skip', '源数据为空，保留原数'); end if;

  insert into mat_month as t (month, country, vid, spu, o, g, c) select p_month, country, vid, spu, o, g, c from _ms
  on conflict (month, country, vid, spu) do update set o = excluded.o, g = excluded.g, c = excluded.c
  where (t.o, t.g, t.c) is distinct from (excluded.o, excluded.g, excluded.c);
  get diagnostics n_row = row_count;
  delete from mat_month t where t.month = p_month
    and not exists (select 1 from _ms s where s.country = t.country and s.vid = t.vid and s.spu = t.spu);
  get diagnostics n_del = row_count;

  insert into mat_vid as t (vid, country, handle, nick, posted, ck)
  select s.vid, s.country, v.handle, coalesce(v.nickname, s.nick), coalesce(left(v.posted_local, 10)::date, s.posted), ''
  from (select vid, min(country) country, max(nick) nick, min(posted) posted from _ms group by 1) s
  left join co_vid v on v.vid = s.vid
  on conflict (vid) do update set handle = coalesce(excluded.handle, t.handle), nick = coalesce(excluded.nick, t.nick), posted = coalesce(excluded.posted, t.posted)
  where (coalesce(excluded.handle, t.handle), coalesce(excluded.nick, t.nick), coalesce(excluded.posted, t.posted)) is distinct from (t.handle, t.nick, t.posted);
  n_vid := mat_ck_refresh();
  return jsonb_build_object('month', p_month, 'rows', (select count(*) from _ms), 'changed', n_row, 'deleted', n_del, 'creators', n_vid);
end $$;

-- 达人归并键
create or replace function public.mat_ck_refresh() returns int language plpgsql set search_path = public set statement_timeout = '60s' set work_mem = '32MB' as $$
declare n int;
begin
  with v as (
    select vid, country, ck,
           nullif(lower(regexp_replace(regexp_replace(btrim(coalesce(handle, '')), '^@+', ''), '\s+', '', 'g')), '') hk,
           nullif(lower(btrim(regexp_replace(normalize(coalesce(nick, ''), NFKC), '\s+', ' ', 'g'))), '') nk
    from mat_vid
  ), m as (
    select country, nk, min(hk) hk from v
    where hk is not null and nk is not null and nk not in ('-', '0', 'n/a', 'na', 'none', 'null')
    group by 1, 2 having count(distinct hk) = 1
  ), x as (
    select v.vid, coalesce(v.hk, m.hk, case when v.nk in ('-', '0', 'n/a', 'na', 'none', 'null') then null else v.nk end, 'vid:' || v.vid) k
    from v left join m on m.country = v.country and m.nk = v.nk
  )
  update mat_vid t set ck = x.k from x where x.vid = t.vid and t.ck is distinct from x.k;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.mat_daily() returns jsonb language plpgsql set search_path = public set statement_timeout = '300s' as $$
declare d date := (now() at time zone 'Asia/Singapore')::date; r jsonb := '[]';
begin
  perform mat_pid_refresh();
  if extract(day from d) <= 5 then r := r || mat_refresh(to_char(d - interval '1 month', 'YYYYMM')::int); end if;
  return r || mat_refresh(to_char(d, 'YYYYMM')::int);
end $$;

-- 飞书「素材表现表」历史：p = [[站点, 商品ID, 昵称, VID, 发布 YYYYMMDD, 月 YYYYMM, 货号, 订单, 花费美分, GMV美分], …]
-- 分批调用：第一批 p_first=true 先清 2025 年，其后累加（飞书同一 站点×商品×VID×月 可能有多行）；中途失败要从头再来。
-- 订单 / 金额只写 2025 年；达人名、发布时间只补空缺；货号只补 SKU匹配表 里没有的商品。
create or replace function public.mat_import_rows(p jsonb, p_first boolean) returns int language plpgsql set search_path = public set statement_timeout = '60s' as $$
declare n int;
begin
  create temp table if not exists _mi (country text, spu bigint, nick text, vid bigint, posted date, month int, sku text, o int, c int, g int);
  truncate _mi;
  insert into _mi select e->>0, (e->>1)::bigint, nullif(btrim(e->>2), ''), (e->>3)::bigint,
    case when e->>4 ~ '^20\d{6}$' then to_date(e->>4, 'YYYYMMDD') end, (e->>5)::int, mat_codes(e->>6), (e->>7)::int, (e->>8)::int, (e->>9)::int
  from jsonb_array_elements(p) e;
  if p_first then delete from mat_month where month < 202601; end if;
  insert into mat_month as t (month, country, vid, spu, o, g, c)
  select month, country, vid, spu, sum(o), sum(g), sum(c) from _mi where month < 202601 group by 1, 2, 3, 4
  on conflict (month, country, vid, spu) do update set o = t.o + excluded.o, g = t.g + excluded.g, c = t.c + excluded.c;
  get diagnostics n = row_count;
  insert into mat_vid as t (vid, country, handle, nick, posted, ck)
  select s.vid, s.country, v.handle, coalesce(v.nickname, s.nick), coalesce(left(v.posted_local, 10)::date, s.posted), ''
  from (select vid, min(country) country, max(nick) nick, min(posted) posted from _mi group by 1) s left join co_vid v on v.vid = s.vid
  on conflict (vid) do update set nick = coalesce(t.nick, excluded.nick), posted = coalesce(t.posted, excluded.posted)
  where (t.nick is null and excluded.nick is not null) or (t.posted is null and excluded.posted is not null);
  insert into mat_pid (spu, sku) select distinct on (spu) spu, sku from _mi where sku is not null order by spu, month desc on conflict (spu) do nothing;
  return n;
end $$;

-- 月度视图：p_dim C=达人 M=素材 S=货号；p_met o/g/c/r；p_sort 0=合计，否则月份；p_mix ''/'0' 未混剪/'1' 有混剪；p_sku 只看该货号（货号展开行）
create or replace function public.mat_month_query(
  p_dim text, p_met text, p_from int, p_to int, p_countries text[], p_q text, p_mix text, p_mix_site text, p_sku text,
  p_sort int, p_dir text, p_offset int, p_limit int
) returns jsonb language sql stable set search_path = public set work_mem = '48MB' set statement_timeout = '60s' set enable_nestloop = off as $$
with mx as materialized (
  select distinct vid from mat_mix where deleted_at is null and (coalesce(p_mix_site, '') = '' or site = p_mix_site)
), j as materialized (
  select m.month, m.country, m.vid, m.spu, m.o, m.g, m.c,
         case p_dim when 'C' then v.ck when 'M' then m.vid::text else coalesce(p.sku, '') end k, coalesce(p.sku, '') sku,
         case when coalesce(p_q, '') = '' then true else position(lower(p_q) in lower(concat_ws(' ', v.handle, v.nick, m.vid::text, p.sku, m.spu::text))) > 0 end hit
  from mat_month m join mat_vid v on v.vid = m.vid left join mat_pid p on p.spu = m.spu
  left join mx on p_dim = 'M' and mx.vid = m.vid
  where m.month between p_from and p_to
    and (p_countries is null or m.country = any(p_countries))
    and (coalesce(p_sku, '') = '' or p.sku = p_sku)
    and (p_dim <> 'M' or coalesce(p_mix, '') = '' or (p_mix = '1') = (mx.vid is not null))
), km as materialized (
  select country, k, month, sum(o) o, sum(g) g, sum(c) c, bool_or(hit) hit from j group by 1, 2, 3
), gs as materialized (
  select country, k,
         case p_met when 'o' then sum(o) filter (where p_sort in (0, month)) when 'g' then sum(g) filter (where p_sort in (0, month)) when 'c' then sum(c) filter (where p_sort in (0, month))
           else (sum(g) filter (where p_sort in (0, month)))::numeric / nullif(sum(c) filter (where p_sort in (0, month)), 0) end s,
         max(case p_met when 'o' then o when 'g' then g when 'c' then c else 0 end) mv, sum(o) o
  from km group by 1, 2
  having bool_or(hit) and case p_met when 'o' then sum(o) <> 0 when 'g' then sum(g) <> 0 when 'c' then sum(c) <> 0 else sum(c) <> 0 and sum(g) <> 0 end
), pg as materialized (
  select row_number() over (order by case when p_dir = 'asc' then s end asc nulls last, case when p_dir <> 'asc' then s end desc nulls last, o desc, country, k) rn, *
  from gs order by rn offset p_offset limit least(p_limit, 20000)
), pm as (
  select pg.rn, jsonb_object_agg(km.month, jsonb_build_array(km.o, km.g, km.c)) m from pg join km on km.country = pg.country and km.k = pg.k group by 1
), pv as materialized (   -- 本页行的商品 / 货号明细
  select pg.rn, j.spu, j.sku, sum(j.o) o, sum(j.c) c from pg join j on j.country = pg.country and j.k = pg.k where p_dim in ('M', 'S') group by 1, 2, 3
), nv as (
  select pg.rn, count(distinct j.vid) n from pg join j on j.country = pg.country and j.k = pg.k where p_dim = 'S' and j.o > 0 group by 1
), ex as (
  select rn, (array_agg(sku order by o desc, c desc))[1] sku, (array_agg(spu::text order by o desc, c desc))[1] spu,
         case when p_dim = 'S' then jsonb_agg(jsonb_build_array(spu::text, o) order by o desc) end spus
  from pv group by 1
)
select jsonb_build_object(
  'n', (select count(*) from gs),
  'max', (select max(mv) from gs),
  'sum', (select jsonb_object_agg(month, jsonb_build_array(o, g, c)) from (select km.month, sum(km.o) o, sum(km.g) g, sum(km.c) c from km join gs using (country, k) group by 1) t),
  'rows', (select coalesce(jsonb_agg(jsonb_build_array(pg.country, pg.k, pm.m,
             case p_dim
               when 'S' then jsonb_build_array(ex.spus, coalesce(nv.n, 0))
               when 'C' then (select jsonb_build_array((array_agg(v.nick order by v.vid desc) filter (where v.nick is not null))[1], (array_agg(v.handle order by v.vid desc) filter (where v.handle is not null))[1])
                              from mat_vid v where v.country = pg.country and v.ck = pg.k)
               else (select jsonb_build_array(v.nick, v.handle, v.posted, ex.sku, ex.spu) from mat_vid v where v.vid = case when p_dim = 'M' then pg.k::bigint end) end) order by pg.rn), '[]')
           from pg join pm using (rn) left join ex using (rn) left join nv using (rn)))
$$;

-- 联盟订单拆自然 / 广告（数据 2026-10-24 起）：[[站点, VID, 商品ID, 订单, 广告单, 金额, 广告单金额], …]；ads_rate 非空 = 按广告佣金计佣
create or replace function public.mat_split(p_start date, p_end date) returns jsonb language sql stable set search_path = public set statement_timeout = '60s' set work_mem = '16MB' as $$
  select coalesce(jsonb_agg(jsonb_build_array(country, vid, pid, n, a, round(t, 2), round(ta, 2))), '[]') from (
    select case when coalesce(s.app_code, 'sea') in ('', 'sea') then s.region else upper(s.app_code) end country, l.content_id vid, l.product_id pid,
           count(distinct l.order_id) n, count(distinct l.order_id) filter (where l.ads_rate is not null) a,
           sum(l.price * l.qty) t, coalesce(sum(l.price * l.qty) filter (where l.ads_rate is not null), 0) ta
    from aff_order_lines l join tts_shops s on s.shop_id = l.shop_id
    where l.order_date between p_start and p_end and l.content_type = 'VIDEO' and l.content_id ~ '^\d+$'
    group by 1, 2, 3) x
$$;
-- 货号的下单规格（联盟订单 seller_sku，去掉包装后缀 +B4 / +Bc8）：[[规格, 订单], …]
create or replace function public.mat_specs(p_country text, p_sku text, p_start date, p_end date) returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_array(k, n) order by n desc, k), '[]') from (
    select coalesce(nullif(btrim(regexp_replace(l.seller_sku, '\+B[a-z]*\d+', '', 'gi')), ''), '—') k, count(distinct l.order_id) n
    from aff_order_lines l join tts_shops s on s.shop_id = l.shop_id join mat_pid p on p.spu::text = l.product_id
    where l.order_date between p_start and p_end and l.content_type = 'VIDEO' and p.sku = p_sku
      and p_country = case when coalesce(s.app_code, 'sea') in ('', 'sea') then s.region else upper(s.app_code) end
    group by 1) x
$$;
create or replace function public.mat_mix_list() returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_array(id, vid::text, site, account, person, mixed_on, out_vid, created_by) order by id), '[]') from mat_mix where deleted_at is null
$$;
create or replace function public.mat_pid_map(p_spus bigint[]) returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(spu, sku), '{}') from mat_pid where spu = any(p_spus)
$$;
-- 导出 Excel 用：视频发布日期（站点当地）
create or replace function public.mat_posted(p_vids bigint[]) returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(vid, posted), '{}') from mat_vid where vid = any(p_vids) and posted is not null
$$;

do $$ declare f text; begin
  foreach f in array array['mat_codes(text)','mat_pid_refresh()','mat_refresh(int)','mat_ck_refresh()','mat_daily()','mat_import_rows(jsonb,boolean)',
    'mat_month_query(text,text,int,int,text[],text,text,text,text,int,text,int,int)','mat_split(date,date)','mat_specs(text,text,date,date)','mat_mix_list()','mat_pid_map(bigint[])','mat_posted(bigint[])'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- 新加坡 08:56（UTC 00:56）：达人出单 06:00 一轮早已跑完，库在 06:00–09:00 本来就醒着
select cron.schedule('mat-month-daily', '56 0 * * *', $$select public.mat_daily()$$);

notify pgrst, 'reload schema';
select public.ai_reader_refresh_grants();
