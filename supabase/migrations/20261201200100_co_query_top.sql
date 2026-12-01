-- 达人出单「先出第一屏」（1201.436，负责人 2026-12-01 定）：
-- 全量结果约 3.8MB，从库传到服务端再到浏览器要 5–6 秒。第一屏只要：合计、按日走势、按订单排前 p_limit 个达人的明细行。
-- 本函数在库内读 co_query_cached（同一份缓存，口径不变），只把这些小数据传出去（约几十到一两百 KB）；全量随后由页面后台再取。
-- 达人分组键与页面 creatorKey 一致：站点 | 商品卡（vid = -1）| 用户名 | vid:VID（无用户名时）。
-- 商品卡组只留订单前 10 个商品，其余在库内合并为一行：vid = -1、spu = 'other:<商品数>'（页面展开「其他」用）。
-- 返回 {tot:[订单, GMV分, 花费分, 曝光, 点击], daily:{日期:[订单, GMV分, 花费分]}, groups:达人数, rows:[同 co_query2 的行]}
create or replace function public.co_query_top(p_start date, p_end date, p_countries text[], p_limit int)
returns jsonb
language sql
volatile
set search_path = public
as $$
  with a as (
    select public.co_query_cached(p_start, p_end, p_countries) v
  ),
  e as (
    select x,
           (x->>0) || '|' || case when x->>1 = '-1' then '商品卡' else coalesce(x->>9, 'vid:' || (x->>1)) end k
    from a, jsonb_array_elements(a.v) x
  ),
  g as (
    select k, sum((x->>5)::bigint) o from e group by k
  ),
  top as (
    select k from g order by o desc, k limit greatest(p_limit, 1)
  ),
  rs as (
    select e.x, e.k,
           row_number() over (partition by e.k order by (e.x->>5)::bigint desc, e.x->>2) rn
    from e join top using (k)
  ),
  tail as (
    select k, x from rs where x->>1 = '-1' and rn > 10
  ),
  tailagg as (
    select k, min(x->>0) site, count(*) n,
           sum((x->>3)::bigint) c, sum((x->>4)::bigint) gm, sum((x->>5)::bigint) o,
           sum((x->>6)::bigint) i, sum((x->>7)::bigint) cl
    from tail group by k
  ),
  taildays as (
    select t.k, dd.key, sum((dd.value->>0)::numeric) o, sum((dd.value->>1)::numeric) gm, sum((dd.value->>2)::numeric) c
    from tail t, jsonb_each(coalesce(t.x->8, '{}'::jsonb)) dd
    group by t.k, dd.key
  ),
  outrows as (
    select x from rs where not (x->>1 = '-1' and rn > 10)
    union all
    select jsonb_build_array(ta.site, '-1', 'other:' || ta.n, ta.c, ta.gm, ta.o, ta.i, ta.cl,
             coalesce((select jsonb_object_agg(td.key, jsonb_build_array(td.o, td.gm, td.c))
                       from taildays td where td.k = ta.k), '{}'::jsonb),
             null, null, null, null, null, null, null, null, null)
    from tailagg ta
  ),
  d as (
    select dd.key, sum((dd.value->>0)::numeric) o, sum((dd.value->>1)::numeric) gm, sum((dd.value->>2)::numeric) c
    from e, jsonb_each(coalesce(e.x->8, '{}'::jsonb)) dd
    group by dd.key
  )
  select jsonb_build_object(
    'tot', (select jsonb_build_array(
              coalesce(sum((x->>5)::bigint), 0), coalesce(sum((x->>4)::bigint), 0), coalesce(sum((x->>3)::bigint), 0),
              coalesce(sum((x->>6)::bigint), 0), coalesce(sum((x->>7)::bigint), 0)) from e),
    'daily', coalesce((select jsonb_object_agg(key, jsonb_build_array(o, gm, c)) from d), '{}'::jsonb),
    'groups', (select count(*) from g),
    'rows', coalesce((select jsonb_agg(x) from outrows), '[]'::jsonb)
  );
$$;
revoke all on function public.co_query_top(date, date, text[], int) from public, anon, authenticated;
grant execute on function public.co_query_top(date, date, text[], int) to service_role;
