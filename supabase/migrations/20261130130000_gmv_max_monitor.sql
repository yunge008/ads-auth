-- GMV MAX监控规则（docs/GMV_MAX_MONITOR_PLAN.md，1130.387）
-- 只给服务端路由（service role）读写；RLS 开、无策略。AI 只读通道需另跑 select public.ai_db_refresh_grants();

-- 飞书「SKU匹配表-TK」行号（feishu-read-sku 写入），用于取「每个 PID 在飞书表里的第一个 SKU」
alter table public.sku_product_map add column if not exists row_no integer;

-- 设置：开哪些站点 + 规则参数（jsonb，缺的键用代码默认值）+ 定时任务游标
create table if not exists public.gmm_settings (
  id integer primary key default 1 check (id = 1),
  countries text[] not null default '{MX-AR}',
  params jsonb not null default '{}'::jsonb,
  run_slot timestamptz,        -- 当前这一轮（每 30 分钟一轮）的时刻
  run_cursor integer,          -- 本轮下一个步骤序号；null = 本轮已完成
  run_tries integer not null default 0,
  updated_at timestamptz default now()
);
insert into public.gmm_settings (id) values (1) on conflict (id) do nothing;

-- 广告户时区（/advertiser/info/，每天查一次）
create table if not exists public.gmm_adv (
  advertiser_id bigint primary key,
  country text,
  timezone text,
  checked_at timestamptz
);

-- 广告组（/gmv_max/campaign/get/ 每轮刷新名称、状态；/campaign/gmv_max/info/ 每 6 小时刷新商品列表与 ROI 目标）
create table if not exists public.gmm_campaign (
  advertiser_id bigint not null,
  campaign_id bigint not null,
  country text,
  name text,
  status text,                 -- operation_status：ENABLE / DISABLE …
  specific_type text,          -- product_specific_type：ALL = 全店组，CUSTOMIZED_PRODUCTS = 指定商品
  roas_bid numeric,
  spus bigint[],
  seen_at timestamptz,         -- 最近一次在列表里看到
  info_at timestamptz,         -- 最近一次取到 info
  info_error text,
  primary key (advertiser_id, campaign_id)
);

-- 当天累计快照（每 30 分钟一份，广告户时区的「今天」截至此刻）；滚动保留约 50 小时，只为「和昨天同时段比」
create table if not exists public.gmm_intraday (
  snap_at timestamptz not null,
  advertiser_id bigint not null,
  local_day date not null,
  campaign_id bigint not null,
  vid bigint not null,         -- 商品卡 = -1
  spu bigint not null,
  cost_c integer not null default 0,
  gmv_c integer not null default 0,
  orders integer not null default 0,
  primary key (snap_at, advertiser_id, campaign_id, vid, spu)
);
create index if not exists gmm_intraday_adv_snap on public.gmm_intraday (advertiser_id, snap_at);

-- 每份快照的结果（用于找「昨天同时段」那一份、页面显示更新时间与错误）
create table if not exists public.gmm_snap (
  snap_at timestamptz not null,
  advertiser_id bigint not null,
  local_day date,
  local_time text,             -- 广告户当地时刻 HH:MM
  rows integer,
  error text,
  primary key (snap_at, advertiser_id)
);

-- 商品详情（TikTok Shop /product/202309/products/{id}）：listing 名称 + 第一个 SKU
create table if not exists public.gmm_product (
  product_id bigint primary key,
  country text,
  title text,
  first_sku text,              -- 接口 skus[0].seller_sku 原样
  checked_at timestamptz,
  error text
);

alter table public.gmm_settings enable row level security;
alter table public.gmm_adv enable row level security;
alter table public.gmm_campaign enable row level security;
alter table public.gmm_intraday enable row level security;
alter table public.gmm_snap enable row level security;
alter table public.gmm_product enable row level security;

-- 定时：每小时 :17 / :47 开一轮，:22 / :27 / :52 / :57 续跑没跑完的（每次 ≤25 秒）。
-- 错峰（API_RATE_LIMITS §6/§7.2）：达人出单的 BC 报表占 :00–:14、:30–:44，这里用 :15–:29、:45–:59。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/gmv-max-monitor-cron';
begin
  if exists (select 1 from cron.job where jobname = 'gmv-max-monitor') then
    perform cron.unschedule('gmv-max-monitor');
  end if;
  perform cron.schedule('gmv-max-monitor', '17,22,27,47,52,57 * * * *',
    format('select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 60000);', url));
end $$;
