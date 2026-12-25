-- 评论 → Shopify（Judge.me）网页导出（负责人 2026-12-25「做」）
-- review_jm = 未导入过 Shopify 的 4～5★ 有文字评论，一条一行：待审（status null）/ 可导 ok / 剔除 drop / 已导出 exported。
-- 审核结论由 Claude 写入（ai_review_jm_set，口令同 ai_db_query）；网页只读可导的、导出时标记。
-- 是否导入过仍以 review_marks.shopify_file 为准，导出 / 撤销时两张表一起改（同一事务）。
-- 单独建小表：库 IO 紧张时 review_marks（14MB）、review_texts（85MB）整表读会超 3 秒；本表约 5 万行、10MB 内。
-- 回退：drop table public.review_jm, public.review_jm_files cascade;
--       drop function public.jm_code(text), public.review_jm_fill(date), public.ai_review_jm_fill(int), public.ai_review_jm_set(jsonb),
--       public.review_jm_summary(), public.review_jm_rows(text[],text), public.review_jm_export(text[],text,text,text), public.review_jm_undo(text,text);

-- 商家 SKU → 款号数字（口径同 skill tk-reviews-to-judgeme）：取第一个货号的 3～4 位数字；303=3136；
-- 含 375/376 → 375（Family）；108+439 → 439（戒指套装）；包装码 B/D 开头、AR000、认不出 → null
create or replace function public.jm_code(p text)
returns text language plpgsql immutable set search_path = pg_catalog as $$
declare x text; m text[]; d text; ds text[] := '{}'; first text; i int := 0;
begin
  foreach x in array string_to_array(upper(coalesce(p, '')), '+') loop
    i := i + 1; d := null;
    m := regexp_match(btrim(x), '^(AR|NE)?[\s_-]*(\d{3,4})(?!\d)');
    if m is not null then
      d := case when m[1] = 'AR' and m[2] = '063' then '1063' when m[2] = '303' then '3136' else m[2] end;
      if d !~ '^[1-8]' then d := null; end if;
    end if;
    if i = 1 then first := d; end if;
    if d is not null then ds := ds || d; end if;
  end loop;
  if first is null then return null; end if;
  if ds && '{375,376}'::text[] then return '375'; end if;
  if first = '108' and '439' = any(ds) then return '439'; end if;
  return first;
end;
$$;

create table if not exists public.review_jm (
  review_id   text primary key,          -- = review_texts.review_id
  code        text,                      -- jm_code(下单时商家 SKU)；null = 没有货号
  star        smallint not null,
  at          date,                      -- 评论日期
  has_img     boolean not null default false,
  src         text not null,             -- md5(星级+原文)：买家改过就退回待审
  status      text check (status in ('ok', 'drop', 'exported')),   -- null = 待审
  reason      text,                      -- 剔除原因（中文）
  lang        text,                      -- 原文语言 en / es / th / ja / tl / vi / x
  name        text,                      -- 买家名（库里早期评论没有，审核时从飞书补）
  body_en     text,                      -- 英文展示文本（英文原文 = 原样）
  title_en    text,
  reply_en    text,
  body_lo     text,                      -- es / th / ja 原文，按比例保留原文时用
  title_lo    text,
  reply_lo    text,
  imgs        text[],                    -- 逐张看过、可用的原图链接，≤5
  file        text,                      -- 导出文件名
  updated_at  timestamptz not null default now()
);
create index if not exists review_jm_code on public.review_jm (code, status);
create index if not exists review_jm_file on public.review_jm (file) where file is not null;
alter table public.review_jm enable row level security;
revoke all on public.review_jm from anon, authenticated;

create table if not exists public.review_jm_files (
  file       text primary key,
  created_at timestamptz not null default now(),
  created_by text,
  n          int not null,
  handles    text,                       -- 商品 handle，逗号分隔
  undone_at  timestamptz,
  undone_by  text
);
alter table public.review_jm_files enable row level security;
revoke all on public.review_jm_files from anon, authenticated;

-- 入队：p_since 之后的 4～5★ 有文字、没导入过的评论；原文 / 星级变了退回待审；别处已导入的移出
create or replace function public.review_jm_fill(p_since date)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare n_new int; n_del int;
begin
  with x as (
    select r.review_id, r.star, r.review_at::date at, coalesce(jsonb_array_length(nullif(r.imgs, 'null'::jsonb)), 0) > 0 has_img,
           md5(r.star || '|' || r.content) src,
           jm_code(coalesce(m.merchant_sku, (select c.seller_sku from sku_catalog c where c.country = r.shop_key and c.sku_id = r.sku_id))) code
    from review_texts r left join review_marks m on m.review_id = r.review_id
    where r.review_at >= p_since and r.star >= 4 and r.content ~ '[[:alnum:]]' and m.shopify_file is null
  ), up as (
    insert into review_jm as j (review_id, code, star, at, has_img, src)
    select review_id, code, star, at, has_img, src from x
    on conflict (review_id) do update
      set code = excluded.code, star = excluded.star, at = excluded.at, has_img = excluded.has_img, src = excluded.src,
          status = case when j.src = excluded.src then j.status end, updated_at = now()
      where j.status is distinct from 'exported'
        and (j.code, j.star, j.at, j.has_img, j.src) is distinct from (excluded.code, excluded.star, excluded.at, excluded.has_img, excluded.src)
    returning 1
  ) select count(*) into n_new from up;
  -- 不再是 4～5★，或已在别处（飞书 / skill）标记导入
  delete from review_jm j using review_texts r left join review_marks m on m.review_id = r.review_id
   where r.review_id = j.review_id and r.review_at >= p_since and j.status is distinct from 'exported'
     and (r.star < 4 or m.shopify_file is not null);
  get diagnostics n_del = row_count;
  return jsonb_build_object('changed', n_new, 'removed', n_del);
end;
$$;
revoke all on function public.review_jm_fill(date) from public, anon, authenticated;

-- 每周任务用：补最近 p_days 天
create or replace function public.ai_review_jm_fill(p_days int default 30)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  if public.ai_key_ok() is not true then raise exception '未授权' using errcode = '42501'; end if;
  return public.review_jm_fill(current_date - least(greatest(p_days, 1), 120));
end;
$$;
revoke all on function public.ai_review_jm_fill(int) from public;
grant execute on function public.ai_review_jm_fill(int) to anon, authenticated, service_role;

-- 写审核结论：只写本表，已导出的不动；src 对不上（审核期间买家改过）跳过
create or replace function public.ai_review_jm_set(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare n_in int; n_up int;
begin
  if public.ai_key_ok() is not true then raise exception '未授权' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception 'p_rows 需 1～500 条';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_rows) as t(status text, body_en text, reason text, imgs text[])
             where t.status is null or t.status not in ('ok', 'drop')
                or (t.status = 'ok' and btrim(coalesce(t.body_en, '')) = '')
                or (t.status = 'drop' and btrim(coalesce(t.reason, '')) = '')
                or cardinality(t.imgs) > 5) then
    raise exception 'status 需 ok / drop；ok 要有 body_en，drop 要有 reason，图片 ≤5';
  end if;
  with x as (
    select distinct on (t.review_id) t.* from jsonb_to_recordset(p_rows) as t(review_id text, src text, status text, reason text, lang text, name text,
      body_en text, title_en text, reply_en text, body_lo text, title_lo text, reply_lo text, imgs text[])
    order by t.review_id
  )
  update review_jm j set status = x.status, reason = nullif(x.reason, ''), lang = x.lang, name = nullif(x.name, ''),
      body_en = nullif(x.body_en, ''), title_en = nullif(x.title_en, ''), reply_en = nullif(x.reply_en, ''),
      body_lo = nullif(x.body_lo, ''), title_lo = nullif(x.title_lo, ''), reply_lo = nullif(x.reply_lo, ''),
      imgs = nullif(x.imgs, '{}'), updated_at = now()
    from x where j.review_id = x.review_id and j.src = x.src and j.status is distinct from 'exported';
  get diagnostics n_up = row_count;
  n_in := jsonb_array_length(p_rows);
  return jsonb_build_object('written', n_up, 'skipped', n_in - n_up);
end;
$$;
revoke all on function public.ai_review_jm_set(jsonb) from public;
grant execute on function public.ai_review_jm_set(jsonb) to anon, authenticated, service_role;

-- 以下只给网页服务端（service_role）
create or replace function public.review_jm_summary()
returns jsonb language sql stable security definer set search_path = public, pg_catalog as $$
  select jsonb_build_object(
    'codes', (select coalesce(jsonb_agg(c), '[]') from (
      select code, count(*) filter (where status = 'ok') ok, count(*) filter (where status = 'ok' and imgs is not null) ok_img,
             count(*) filter (where status is null) pending, count(*) filter (where status = 'drop') dropped,
             count(*) filter (where status = 'exported') exported
      from review_jm where code is not null group by code) c),
    'files', (select coalesce(jsonb_agg(f order by f.created_at desc), '[]') from (
      select file, created_at, created_by, n, handles, undone_at from review_jm_files order by created_at desc limit 200) f));
$$;

create or replace function public.review_jm_rows(p_codes text[] default null, p_file text default null)
returns jsonb language sql stable security definer set search_path = public, pg_catalog as $$
  select coalesce(jsonb_agg(to_jsonb(j) - '{src,reason,updated_at,has_img,file}'::text[]), '[]') from review_jm j
  where case when p_file is not null then j.file = p_file and j.status = 'exported' else j.code = any(p_codes) and j.status = 'ok' end;
$$;

-- 导出标记：全部还是「可导」才成立，否则整批失败（防两人同时导同一批）
create or replace function public.review_jm_export(p_ids text[], p_file text, p_handles text, p_by text)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare n int;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then raise exception '没有可导评论'; end if;
  insert into review_jm_files (file, created_by, n, handles) values (p_file, p_by, cardinality(p_ids), p_handles);
  update review_jm set status = 'exported', file = p_file, updated_at = now() where review_id = any(p_ids) and status = 'ok';
  get diagnostics n = row_count;
  if n <> cardinality(p_ids) then raise exception '有 % 条已被导出或改动，请刷新后重试', cardinality(p_ids) - n; end if;
  insert into review_marks as m (review_id, shopify_file) select unnest(p_ids), p_file
    on conflict (review_id) do update set shopify_file = excluded.shopify_file, updated_at = now();
  return jsonb_build_object('n', n);
end;
$$;

create or replace function public.review_jm_undo(p_file text, p_by text)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare n int;
begin
  update review_jm_files set undone_at = now(), undone_by = p_by where file = p_file and undone_at is null;
  if not found then raise exception '没有这个文件或已撤销'; end if;
  update review_marks m set shopify_file = null, updated_at = now() from review_jm j
   where j.file = p_file and j.status = 'exported' and m.review_id = j.review_id and m.shopify_file = p_file;
  update review_jm set status = 'ok', file = null, updated_at = now() where file = p_file and status = 'exported';
  get diagnostics n = row_count;
  return jsonb_build_object('n', n);
end;
$$;
revoke all on function public.review_jm_summary() from public, anon, authenticated;
revoke all on function public.review_jm_rows(text[], text) from public, anon, authenticated;
revoke all on function public.review_jm_export(text[], text, text, text) from public, anon, authenticated;
revoke all on function public.review_jm_undo(text, text) from public, anon, authenticated;
grant execute on function public.review_jm_summary(), public.review_jm_rows(text[], text), public.review_jm_export(text[], text, text, text), public.review_jm_undo(text, text) to service_role;

select public.ai_reader_refresh_grants();
notify pgrst, 'reload schema';

-- 首次入队（全部历史，约 5 万条；库忙时可能要一两分钟，可重复跑）
set statement_timeout = '10min';
select public.review_jm_fill('2020-01-01') as "首次入队";
