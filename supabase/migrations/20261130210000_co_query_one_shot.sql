-- 达人出单页面读取提速（1130.399）：一次查询返回 区间聚合 + 达人名 + 主 SKU + 商品名 + 归属，
-- 取代服务端约 115 次串行请求（co_query 分页 + co_vid / sku_product_map / staff_vid_map / creator_ownership 分批查）。
-- 返回单个 jsonb 数组（不受 PostgREST 1000 行上限影响），每行为紧凑数组：
-- [country, vid, spu, cost_c, gmv_c, orders, imps, clicks, days{date:[o,g,c]}, handle, nickname, author_type, sku, pname, vid_owner, own_handle, own_nick, own_code]
-- own_code = 发布账号表「代号」（主号 / 小号1 / 渠道号…）；用户名优先匹配，VID 无用户名时才用昵称。
-- 口径与 src/lib/creator-orders.server.ts 原逻辑一致：主 SKU = 该商品 merchant_sku 中 AR/NE+3–4 位数字出现最多的；
-- 归属 VID 登记 → 达人 handle → 昵称（规范化同 normHandle / normName）。
-- 自有账号（负责人 2026-11-30）：飞书「剪辑素材登记表 → 发布账号表」A 区域 / D 账户(用户名) / E 昵称 / F 代号，
-- 由 feishu-read-editors 每次整表替换写入；hk / nk 为规范化后的用户名 / 昵称（同 normHandle / normName）。
create table if not exists public.co_own_accounts (
  country text not null,
  handle text,
  nickname text,
  code text,
  hk text,
  nk text,
  synced_at timestamptz not null default now()
);
create index if not exists co_own_accounts_hk on public.co_own_accounts (country, hk);
create index if not exists co_own_accounts_nk on public.co_own_accounts (country, nk);
alter table public.co_own_accounts enable row level security;
revoke all on public.co_own_accounts from anon, authenticated;

create or replace function public.co_query2(p_start date, p_end date, p_countries text[])
returns jsonb
language sql stable
set search_path = public
as $$
with agg as (
  select d.country, d.vid, d.spu,
         sum(d.c)::bigint cost_c, sum(d.g)::bigint gmv_c, sum(d.o)::bigint orders,
         sum(d.i)::bigint imps, sum(d.k)::bigint clicks,
         jsonb_object_agg(d.stat_date::text, jsonb_build_array(d.o, d.g, d.c)) days
  from (
    select country, vid, spu, stat_date,
           sum(cost_c) c, sum(gmv_c) g, sum(orders) o, sum(imps) i, sum(clicks) k
    from public.co_daily
    where stat_date between p_start and p_end
      and (p_countries is null or country = any(p_countries))
    group by 1,2,3,4
  ) d
  group by 1,2,3
),
v as (
  select a.*, cv.handle, cv.nickname, cv.author_type,
         nullif(lower(regexp_replace(regexp_replace(btrim(coalesce(cv.handle,'')), '^@+', ''), '\s+', '', 'g')), '') hk,
         nullif(lower(btrim(regexp_replace(normalize(coalesce(cv.nickname,''), NFKC), '\s+', ' ', 'g'))), '') nk
  from agg a left join public.co_vid cv on cv.vid = a.vid
),
sp as (select distinct spu::text pid from agg),
skc as (
  select m.product_id pid, substring(upper(m.merchant_sku) from '\m((?:AR|NE)\d{3,4})') b, count(*) n
  from public.sku_product_map m join sp on sp.pid = m.product_id
  group by 1,2
),
sk as (
  select distinct on (pid) pid, b from skc where b is not null order by pid, n desc, b
),
pn as (
  select distinct on (m.product_id) m.product_id pid, m.product_name
  from public.sku_product_map m join sp on sp.pid = m.product_id
  order by m.product_id, m.updated_at desc nulls last
),
vo as (
  select s.country, s.vid, min(s.staff_name) staff
  from public.staff_vid_map s
  where s.vid in (select vid::text from agg)
  group by 1,2
)
select coalesce(jsonb_agg(jsonb_build_array(
  v.country, v.vid::text, v.spu::text, v.cost_c, v.gmv_c, v.orders, v.imps, v.clicks, v.days,
  v.handle, v.nickname, v.author_type, sk.b, pn.product_name, vo.staff, oh.owner_bd,
  case when v.nk in ('-','n/a','na','none','null') then null else onk.owner_bd end,
  oa.code
)), '[]'::jsonb)
from v
left join sk on sk.pid = v.spu::text
left join pn on pn.pid = v.spu::text
left join vo on vo.country = v.country and vo.vid = v.vid::text
left join public.creator_ownership oh on oh.country = v.country and oh.key_type = 'HANDLE' and oh.match_key = v.hk and oh.owner_bd is not null
left join public.creator_ownership onk on onk.country = v.country and onk.key_type = 'NICKNAME' and onk.match_key = v.nk and onk.owner_bd is not null
left join lateral (
  select coalesce(nullif(a.code, ''), '自有') code from public.co_own_accounts a
  where a.country = v.country
    and (a.hk = v.hk or (v.hk is null and a.nk = v.nk and v.nk not in ('-','n/a','na','none','null')))
  order by (a.hk = v.hk) desc nulls last
  limit 1
) oa on true
$$;
revoke all on function public.co_query2(date, date, text[]) from public, anon, authenticated;
grant execute on function public.co_query2(date, date, text[]) to service_role;

-- AI 只读通道补授新表（失败不影响上面）
do $$ begin perform public.ai_reader_refresh_grants(); exception when others then null; end $$;
