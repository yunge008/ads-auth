-- 评论查看（负责人 2026-12-02 第二次决定，1202.456）
-- ① 撤回 1202.455「星级认接口」：历史只有抓取数据 → 星级仍以抓取为主（恢复原口径，这是撤回不是新变更）；
--    crawl_until 恢复为抓取覆盖日（= texts_until），之后仍随上传/自动采集推进；抓取还没覆盖到的最近几天由接口快照增量补。
--    接口只做核对：每晚比较 3 天前那天，差异大的发飞书（reviews-cron / crawl_check）。
--    20261202130000 重算的 api_init 都在 2026-11-24（≤ 恢复后的 crawl_until），不计入，无需回滚。
-- ② 评论修改记录：每次抓取入库时，同一评论 ID 的星级 / 内容 / 图片数 / 评价时间与库内不同 → 记一条修改记录；新增买家名（抓取里有才有）。

update public.review_shops set crawl_until = texts_until where texts_until is not null and texts_until > coalesce(crawl_until, date '1900-01-01');

alter table public.review_texts add column if not exists user_name text;

create table if not exists public.review_text_edits (
  id            bigserial primary key,
  review_id     text not null,
  shop_key      text not null,
  product_id    text,
  sku_id        text,
  order_id      text,
  user_name     text,
  detected_at   timestamptz not null default now(),  -- 发现修改的时间（= 那次抓取入库时间，不是买家改的确切时间）
  old_star      smallint, new_star smallint,
  old_content   text,     new_content text,
  old_img_count smallint, new_img_count smallint,
  old_review_at timestamp, new_review_at timestamp
);
create index if not exists review_text_edits_detected_idx on public.review_text_edits (detected_at desc);
create index if not exists review_text_edits_review_idx on public.review_text_edits (review_id);
alter table public.review_text_edits enable row level security;
revoke all on public.review_text_edits from anon, authenticated;

-- 入库：内容 / 回复以本次抓取为准（买家删掉文字也能反映），中文译文保留旧值；
-- 同一批里先按旧值比对写修改记录，再更新（同一语句内各 CTE 看到的是更新前的数据）。
-- 比对时内容压缩空白后比较，避免换行写法不同被当成修改；图片只比数量（链接带签名每次不同）；评价时间只记录不触发（不同来源时区写法可能不同）。
create or replace function public.review_texts_upsert(p_rows jsonb)
returns int language sql set search_path = public as $$
  with x as (
    select * from jsonb_to_recordset(p_rows) as t(
      review_id text, shop_key text, product_id text, sku_id text, seller_sku text, star smallint, review_at timestamp,
      order_id text, content text, content_zh text, reply text, reply_zh text, img_count smallint, imgs jsonb, user_name text)
  ), norm as (
    select x.*, regexp_replace(btrim(coalesce(x.content, '')), '\s+', ' ', 'g') c_norm from x
  ), ed as (
    insert into review_text_edits (review_id, shop_key, product_id, sku_id, order_id, user_name,
                                   old_star, new_star, old_content, new_content, old_img_count, new_img_count, old_review_at, new_review_at)
    select n.review_id, r.shop_key, r.product_id, coalesce(n.sku_id, r.sku_id), coalesce(n.order_id, r.order_id), coalesce(n.user_name, r.user_name),
           r.star, n.star, r.content, n.content, r.img_count, coalesce(n.img_count, 0), r.review_at, n.review_at
    from norm n join review_texts r on r.review_id = n.review_id
    where r.star is distinct from n.star
       or regexp_replace(btrim(coalesce(r.content, '')), '\s+', ' ', 'g') <> n.c_norm
       or coalesce(r.img_count, 0) <> coalesce(n.img_count, 0)
    returning 1
  ), up as (
    insert into review_texts as r (review_id, shop_key, product_id, sku_id, seller_sku, star, review_at, order_id,
                                   content, content_zh, reply, reply_zh, img_count, imgs, user_name)
    select review_id, shop_key, product_id, sku_id, seller_sku, star, review_at, order_id,
           content, content_zh, reply, reply_zh, coalesce(img_count, 0), imgs, user_name from x
    on conflict (review_id) do update set
      star = excluded.star, review_at = excluded.review_at, seller_sku = coalesce(excluded.seller_sku, r.seller_sku),
      order_id = coalesce(excluded.order_id, r.order_id), user_name = coalesce(excluded.user_name, r.user_name),
      content = excluded.content, content_zh = coalesce(excluded.content_zh, r.content_zh),
      reply = excluded.reply, reply_zh = coalesce(excluded.reply_zh, r.reply_zh),
      img_count = excluded.img_count, imgs = coalesce(excluded.imgs, r.imgs), updated_at = now()
    returning 1
  ) select (select count(*)::int from up) + 0 * (select count(*)::int from ed);
$$;
revoke all on function public.review_texts_upsert(jsonb) from public, anon, authenticated;

-- 修改记录查询：按发现日期段 + 站点；关键字匹配 订单号 / 评论内容（改前或改后）/ 买家名 / 商品 ID / 卖家 SKU
create or replace function public.review_edit_list(p_shops text[], p_from date, p_to date, p_q text, p_limit int, p_offset int)
returns jsonb language sql stable set search_path = public as $$
  with a as (
    select e.*, p.seller_sku sku, p.title
    from review_text_edits e left join review_products p on p.shop_key = e.shop_key and p.product_id = e.product_id
    where e.detected_at >= p_from and e.detected_at < p_to + 1
      and (p_shops is null or cardinality(p_shops) = 0 or e.shop_key = any (p_shops))
      and (coalesce(p_q, '') = '' or e.order_id ilike '%' || p_q || '%' or e.user_name ilike '%' || p_q || '%'
           or e.old_content ilike '%' || p_q || '%' or e.new_content ilike '%' || p_q || '%'
           or e.product_id ilike '%' || p_q || '%' or coalesce(p.seller_sku, '') ilike '%' || p_q || '%')
  )
  select jsonb_build_object(
    'total', (select count(*) from a),
    'rows', coalesce((select jsonb_agg(to_jsonb(x)) from (select * from a order by detected_at desc, id desc limit p_limit offset p_offset) x), '[]'::jsonb));
$$;
revoke all on function public.review_edit_list(text[], date, date, text, int, int) from public, anon, authenticated;

select public.ai_reader_refresh_grants();
