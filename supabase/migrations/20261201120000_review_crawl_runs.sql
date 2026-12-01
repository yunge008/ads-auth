-- 评论查看 → 数据 →「紫鸟爬取记录」：评价自动采集（tools/review-crawler）每个站点每天的结果。
-- 一天一个站点一行（新加坡日期），同一天重跑覆盖为最后一次结果，runs 记次数。只由 Edge Function reviews（service role）读写。
create table if not exists public.review_crawl_runs (
  d            date        not null,              -- 采集日（新加坡时间）
  shop_key     text        not null,              -- 站点：PH / PH2 / TH / …
  ok           boolean     not null,
  rows_in_range integer,                           -- 日期段内评价条数（入库条数）
  rows_total   integer,                            -- 接口返回条数（含段外）
  texts        integer,                            -- 有评论或回复的条数
  products     integer,
  range_from   date,
  range_to     date,
  msg          text,                               -- 失败原因（ok=false）
  runs         integer     not null default 1,
  updated_at   timestamptz not null default now(),
  primary key (d, shop_key)
);
alter table public.review_crawl_runs enable row level security;
