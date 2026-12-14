-- SKU 主表：TikTok Shop 接口每天刷新 11 个授权店的商品 / SKU（1215.621，负责人 2026-12-14 批准，先与飞书平行跑一个月）。
-- 计划：https://claude.ai/artifact/1H63J3MKo7LQqPC6m3uBxr
-- 平行期：本表只用于与飞书「SKU匹配表-TK」比对（结果写到同文档「SKU匹配表-TK-比对」sheet），
--         sku_product_map 仍由飞书同步，项目内功能读数不变。切换（开关 sku_source='api'）另行确认。
-- 规模：约 16k 行，每行约 0.5KB → 约 8MB。
create table if not exists public.sku_catalog (
  country             text not null,          -- 飞书「国家」列代码：PH / PH2 / MX-AR / MX-SJ / MX-NE …
  sku_id              text not null,
  shop_id             text,
  product_id          text not null,
  product_name        text,
  seller_sku          text not null default '',
  variant             text,                    -- 销售变体选项（商品详情 sales_attributes）；null = 还没取详情
  product_status      text,                    -- 接口商品状态 ACTIVATE / SELLER_DEACTIVATED / DELETED …
  sku_order           int,                     -- PID 内 SKU 顺序（接口返回顺序）
  product_update_time bigint,                  -- 接口 update_time（秒）
  first_seen          date,                    -- 接口第一次出现（新加坡日期）
  api_seen_at         timestamptz,             -- 最近一次在接口列表里出现
  detail_at           timestamptz,             -- 最近一次取详情（变体）
  -- 飞书侧（比对时写入）
  f_row               int,                     -- 源表行号
  f_seen_at           timestamptz,
  sku_override        text,                    -- 比对 sheet N 列「商家SKU修正」（人工）
  decision            text,                    -- 比对 sheet S 列「处理」（人工）
  verdict             text,                    -- 最近一次比对结果
  updated_at          timestamptz not null default now(),
  primary key (country, sku_id)
);
create index if not exists sku_catalog_pid on public.sku_catalog (country, product_id);
alter table public.sku_catalog enable row level security;

-- 运行状态（比对 sheet id、最近一次计数、每日计数历史、开关）
create table if not exists public.sku_sync_state (
  id         text primary key,
  state      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.sku_sync_state enable row level security;
insert into public.sku_sync_state (id, state) values ('main', '{"sku_source":"feishu"}'::jsonb)
on conflict (id) do nothing;

-- AI 只读通道补授新表（函数已存在时）
do $$ begin
  perform public.ai_db_refresh_grants();
exception when undefined_function then null; when others then null;
end $$;
