-- 评论标记（负责人 2026-12-24）：飞书「总评论表」的「分类」「shopify已同步」迁进库。
-- 单独建表，不改 review_texts（整表重写约 69MB 死行，且每晚抓取入库会更新那张表）。
-- 停写飞书前以飞书为准，tools/review-zh 的 marks 命令每周单向同步过来；停写后以库为准。
-- 回退：drop function public.ai_review_marks_set(jsonb); drop table public.review_marks;（飞书原表不受影响）

create table if not exists public.review_marks (
  review_id    text primary key,          -- = review_texts.review_id
  tags         text[],                    -- 分类，如 {好评·外观好看,履约·物流慢}；null = 未分类
  shopify_file text,                      -- shopify已同步：导入文件名 /「已导入」；null = 没导入过 Shopify
  merchant_sku text,                      -- 下单时的商家 SKU（按订单回填）；sku_catalog 只有现行 SKU，改过货号的对不上
  updated_at   timestamptz not null default now()
);
alter table public.review_marks enable row level security;
revoke all on public.review_marks from anon, authenticated;

-- 写入口：只写本表，口令同 ai_db_query（请求头 x-ai-db-key =「AI只读」账号口令，停用账号即失效）。
-- 传入的行整行覆盖（含清空）；库里没有的评论跳过；值没变的不写。
create or replace function public.ai_review_marks_set(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare n_in int; n_hit int; n_chg int;
begin
  if public.ai_key_ok() is not true then raise exception '未授权' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 2000 then
    raise exception 'p_rows 需 1～2000 条';
  end if;
  with x as (
    select distinct on (t.review_id) t.review_id, nullif(t.tags, '{}') tags,
           nullif(btrim(t.shopify_file), '') shopify_file, nullif(btrim(t.merchant_sku), '') merchant_sku
    from jsonb_to_recordset(p_rows) as t(review_id text, tags text[], shopify_file text, merchant_sku text)
    where exists (select 1 from review_texts r where r.review_id = t.review_id)
    order by t.review_id
  ), up as (
    insert into review_marks as m (review_id, tags, shopify_file, merchant_sku)
    select * from x
    on conflict (review_id) do update
      set tags = excluded.tags, shopify_file = excluded.shopify_file, merchant_sku = excluded.merchant_sku, updated_at = now()
      where (m.tags, m.shopify_file, m.merchant_sku) is distinct from (excluded.tags, excluded.shopify_file, excluded.merchant_sku)
    returning 1
  )
  select jsonb_array_length(p_rows), (select count(*) from x), (select count(*) from up) into n_in, n_hit, n_chg;
  return jsonb_build_object('changed', n_chg, 'same', n_hit - n_chg, 'missing', n_in - n_hit);
end;
$$;
revoke all on function public.ai_review_marks_set(jsonb) from public;
grant execute on function public.ai_review_marks_set(jsonb) to anon, authenticated, service_role;

select public.ai_reader_refresh_grants();
notify pgrst, 'reload schema';
