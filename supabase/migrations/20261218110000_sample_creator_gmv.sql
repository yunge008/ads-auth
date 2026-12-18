-- 申样审核「出单 7/30 天」列（1218.680，负责人 2026-12-18：达人建联表拉通达人出单表，近 7 / 30 天 GMV，悬停前三站点和 SKU）
-- 数据 = 达人出单页同一份：co_daily（GMV Max 素材 × 商品 × 天，USD 分）按 co_vid.handle 汇总；所有站点；商品卡（vid=-1）不算。
-- 天数按新加坡今天往回：7 天 = 今天 -6 ~ 今天（与达人出单「近 7 天」相同）。
-- SKU = 与达人出单相同的基础款号（sku_product_map 商家 SKU 里的 AR/NE+数字，取该商品出现最多的），没有就显示 PID。
-- 返回 {用户名: [g7分, g30分, o7, o30, [[站点, g30分, g7分]×≤3], [[SKU, g30分, g7分]×≤3], 站点数, SKU数]}，只返回有出单的用户名。
create or replace function public.sample_creator_gmv(p_handles text[])
returns jsonb
language sql stable
set search_path = public
as $$
with h as (
  select distinct lower(regexp_replace(regexp_replace(btrim(x), '^@+', ''), '\s+', '', 'g')) hk
  from unnest(p_handles) x where coalesce(btrim(x), '') <> ''
),
t as (select (now() at time zone 'Asia/Singapore')::date d),
v as (
  select cv.vid, h.hk
  from public.co_vid cv
  join h on h.hk = lower(regexp_replace(regexp_replace(btrim(coalesce(cv.handle, '')), '^@+', ''), '\s+', '', 'g'))
),
d as (
  select v.hk, c.country, c.spu, c.gmv_c, c.orders, c.stat_date >= t.d - 6 r7
  from public.co_daily c join v on v.vid = c.vid cross join t
  where c.stat_date between t.d - 29 and t.d
),
skc as (
  select m.product_id pid, substring(upper(m.merchant_sku) from '\m((?:AR|NE)\d{3,4})') b, count(*) n
  from public.sku_product_map m where m.product_id in (select distinct spu::text from d)
  group by 1, 2
),
sk as (select distinct on (pid) pid, b from skc where b is not null order by pid, n desc, b),
tot as (
  select hk, sum(gmv_c) filter (where r7) g7, sum(gmv_c) g30, sum(orders) filter (where r7) o7, sum(orders) o30
  from d group by hk
),
st as (
  select hk, country k, sum(gmv_c) g30, coalesce(sum(gmv_c) filter (where r7), 0) g7,
         row_number() over (partition by hk order by sum(gmv_c) desc, country) rn, count(*) over (partition by hk) n
  from d group by hk, country
),
su as (
  select d.hk, coalesce(sk.b, 'PID ' || d.spu::text) k, sum(d.gmv_c) g30, coalesce(sum(d.gmv_c) filter (where d.r7), 0) g7,
         row_number() over (partition by d.hk order by sum(d.gmv_c) desc, coalesce(sk.b, 'PID ' || d.spu::text)) rn,
         count(*) over (partition by d.hk) n
  from d left join sk on sk.pid = d.spu::text
  group by d.hk, coalesce(sk.b, 'PID ' || d.spu::text)
)
select coalesce(jsonb_object_agg(tot.hk, jsonb_build_array(
  coalesce(tot.g7, 0), tot.g30, coalesce(tot.o7, 0), tot.o30,
  (select coalesce(jsonb_agg(jsonb_build_array(k, g30, g7) order by rn), '[]'::jsonb) from st where st.hk = tot.hk and rn <= 3),
  (select coalesce(jsonb_agg(jsonb_build_array(k, g30, g7) order by rn), '[]'::jsonb) from su where su.hk = tot.hk and rn <= 3),
  (select max(n) from st where st.hk = tot.hk),
  (select max(n) from su where su.hk = tot.hk)
)), '{}'::jsonb)
from tot
where tot.g30 <> 0 or tot.o30 <> 0
$$;
revoke all on function public.sample_creator_gmv(text[]) from public, anon, authenticated;
grant execute on function public.sample_creator_gmv(text[]) to service_role;
