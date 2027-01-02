-- 投放分析（0102.864，负责人 2027-01-02）：取代 GMV Max 日报。
-- 1) ad_analysis(起, 止)：一次扫描 co_daily，返回整页用的数据（站点 × 天、广告组、组 × 商品、全部素材）；
--    结果按日期范围存进 co_payload_cache（site_key='#ad'），达人出单同步有更新才重算，切站点 / 分组 / 门槛 / 搜索都在页面里做，不再查库。
-- 2) ad_prefs：每个账号自己的门槛设置。
-- 只给服务端路由（service role）用。回退：drop function public.ad_analysis(date,date); drop function public.ad_analysis_build(date,date); drop table public.ad_prefs;
create table if not exists public.ad_prefs (
  account_name text primary key,
  prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.ad_prefs enable row level security;
revoke all on public.ad_prefs from anon, authenticated;
grant select, insert, update, delete on public.ad_prefs to service_role;

create or replace function public.ad_analysis_build(p_start date, p_end date)
returns jsonb language sql stable set search_path = public set work_mem = '32MB' set enable_nestloop = off   -- CTE 行数估不准，嵌套循环会从 1 秒变 100 秒
as $$
with raw as materialized (
  select stat_date, country, advertiser_id, cid, vid, spu,
         sum(cost_c)::bigint c, sum(gmv_c)::bigint g, sum(orders)::bigint o, sum(imps)::bigint i, sum(clicks)::bigint k
  from (select *, coalesce(campaign_id, 0) cid from co_daily where stat_date between p_start and p_end) d
  group by grouping sets ((stat_date, country), (country, advertiser_id, cid, vid, spu))
), b as materialized (
  select * from raw where stat_date is null
), pre as (   -- 上一段同样天数，只要站点合计；超过 31 天不算
  select country, sum(cost_c)::bigint c, sum(gmv_c)::bigint g, count(distinct stat_date) n
  from co_daily where p_end - p_start < 31 and stat_date between p_start - (p_end - p_start + 1) and p_start - 1
  group by 1
), gr as (    -- 广告组，i0 = 下标
  select (row_number() over (order by sum(c) desc, sum(g) desc, advertiser_id, cid) - 1)::int i0,
         country, advertiser_id, cid, sum(c) c, sum(g) g, sum(o) o, sum(i) i, sum(k) k,
         count(distinct vid) filter (where vid > 0 and c > 0) v
  from b group by country, advertiser_id, cid
), pr as (    -- 商品，i0 = 下标
  select (row_number() over (order by country, spu) - 1)::int i0, country, spu from (select distinct country, spu from b) x
), pn as (
  select pr.i0, max(m.product_name) nm, string_agg(distinct m.merchant_sku, ',' order by m.merchant_sku) sku
  from pr join sku_product_map m on m.product_id = pr.spu::text and m.country = pr.country group by 1
), gp as (
  select gr.i0 gi, pr.i0 pi, sum(b.c) c, sum(b.g) g, sum(b.o) o
  from b join gr on gr.country = b.country and gr.advertiser_id = b.advertiser_id and gr.cid = b.cid
         join pr on pr.country = b.country and pr.spu = b.spu
  group by 1, 2
), m as (     -- 素材：一个站点一个 VID 一行；组 / 商品取花费（GMV）最大的
  select country, vid, sum(c) c, sum(g) g, sum(o) o, sum(i) i, sum(k) k, count(distinct spu) n,
         (array_agg(spu order by g desc, c desc, spu))[1] spu,
         (array_agg(advertiser_id order by c desc, g desc, cid))[1] adv,
         (array_agg(cid order by c desc, g desc, cid))[1] cid
  from b where vid > 0 group by country, vid
), st as (
  select distinct on (x.country, x.vid) x.country, x.vid, s.status
  from (select distinct country, advertiser_id, vid from b where vid > 0) x
  join co_vid_status s on s.advertiser_id = x.advertiser_id and s.vid = x.vid
  order by x.country, x.vid, s.updated_at desc
)
select jsonb_build_object(
  'days', (select coalesce(jsonb_agg(jsonb_build_array(country, stat_date, c, g, o) order by stat_date, country), '[]') from raw where stat_date is not null),
  'prev', (select coalesce(jsonb_agg(jsonb_build_array(country, c, g, n)), '[]') from pre),
  'groups', (select coalesce(jsonb_agg(jsonb_build_array(gr.country, gr.cid::text, cc.name, cc.status, gr.c, gr.g, gr.o, gr.i, gr.k, gr.v) order by gr.i0), '[]')
             from gr left join co_campaign cc on cc.advertiser_id = gr.advertiser_id and cc.campaign_id = gr.cid),
  'pids', (select coalesce(jsonb_agg(jsonb_build_array(pr.spu::text, pn.nm, left(pn.sku, 300)) order by pr.i0), '[]') from pr left join pn on pn.i0 = pr.i0),
  'gp', (select coalesce(jsonb_agg(jsonb_build_array(gi, pi, c, g, o) order by gi, c desc, g desc), '[]') from gp),
  'mats', (select coalesce(jsonb_agg(jsonb_build_array(m.country, m.vid::text, m.c, m.g, m.o, m.i, m.k, pr.i0, m.n, gr.i0, st.status, v.handle, v.nickname, left(v.posted_local, 10), v.author_type)
                                     order by m.g desc, m.c desc, m.vid), '[]')
           from m join pr on pr.country = m.country and pr.spu = m.spu
                  join gr on gr.country = m.country and gr.advertiser_id = m.adv and gr.cid = m.cid
                  left join st on st.country = m.country and st.vid = m.vid
                  left join co_vid v on v.vid = m.vid),
  'min', (select min(stat_date) from co_daily),
  'synced', (select max(last_ok_at) from co_state)
)
$$;

create or replace function public.ad_analysis(p_start date, p_end date)
returns text language plpgsql volatile set search_path = public
as $$
declare r text; t timestamptz := clock_timestamp();
begin
  if p_start > p_end or p_end - p_start > 92 then raise exception '日期范围最多 93 天'; end if;
  select payload into r from co_payload_cache
   where d_start = p_start and d_end = p_end and site_key = '#ad'
     and built_at > coalesce((select max(last_ok_at) from co_state), '-infinity');
  if r is not null then return r; end if;
  r := ad_analysis_build(p_start, p_end)::text;
  delete from co_payload_cache where site_key = '#ad' and built_at < now() - interval '2 days';
  insert into co_payload_cache (d_start, d_end, site_key, built_at, payload) values (p_start, p_end, '#ad', t, r)
  on conflict (d_start, d_end, site_key) do update set built_at = excluded.built_at, payload = excluded.payload;
  return r;
end $$;

revoke all on function public.ad_analysis_build(date, date) from public, anon, authenticated;
revoke all on function public.ad_analysis(date, date) from public, anon, authenticated;
grant execute on function public.ad_analysis_build(date, date), public.ad_analysis(date, date) to service_role;
notify pgrst, 'reload schema';
select public.ai_reader_refresh_grants();
