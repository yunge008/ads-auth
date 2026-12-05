-- 刻字订单客服跟进（负责人 2026-12-05）：整单 ≥3 件且含刻字 → 下单即登记飞书，直到商家备注 / 飞书「已解决」/ 已发货 / 已取消。
-- 写入方：/api/public/hooks/engrave-followup-cron（src/lib/engrave-followup.server.ts）。只存最小字段，不存备注/留言原文；关闭满 30 天由任务删除。
-- 测试期：enabled = false（定时任务跳过），先手动 dry_run 核对；核对通过后 update ... set enabled = true。

create table if not exists public.engrave_followups (
  shop_id text not null,
  order_id text not null,
  region text,
  shop_name text,
  create_time timestamptz,
  item_qty int not null default 0,
  engrave_qty int not null default 0,
  engrave_skus text not null default '',
  order_status text,
  status text not null default 'OPEN',          -- OPEN / CLOSED
  close_reason text,                            -- 已备注 / 已解决 / 已发货 / 已取消 / 件数变化
  first_flagged_at timestamptz not null default now(),
  last_checked_at timestamptz not null default now(),
  closed_at timestamptz,
  check_count int not null default 0,
  primary key (shop_id, order_id)
);
create index if not exists engrave_followups_open on public.engrave_followups (status, shop_id);
alter table public.engrave_followups enable row level security;

create table if not exists public.engrave_followup_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,
  min_items int not null default 3,
  lookback_days int not null default 14,
  shop_ids text[] not null default '{}',
  feishu_spreadsheet text,
  feishu_sheet_id text,
  running_until timestamptz,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_report jsonb
);
alter table public.engrave_followup_settings enable row level security;

-- 测试范围：ARTPHRO.PH、ARTPHRO.Chic（PH2）、ARTPHRO.TH；飞书测试表「刻字订单跟进（测试）」
insert into public.engrave_followup_settings (id, enabled, shop_ids, feishu_spreadsheet, feishu_sheet_id)
values (1, false, array['8646920450261288950', '8647747183617214371', '8646920450314045430'], 'BlwRswMwdhQv21tijN1crFg6nZd', 'f1d34f')
on conflict (id) do nothing;

-- 北京 07:50 / 12:50 / 16:50（UTC 23:50 / 04:50 / 08:50）。避开 :00–:14 达人出单写库；与 06:40 订单入库、09:10 SEA 库存不重叠。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/engrave-followup-cron';
begin
  if exists (select 1 from cron.job where jobname = 'engrave-followup') then
    perform cron.unschedule('engrave-followup');
  end if;
  perform cron.schedule('engrave-followup', '50 23,4,8 * * *',
    format('select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 300000);', url));
end $$;

-- AI 只读通道补授：不在此调用（SQL Editor 身份调用会报 42501），由 AI 经 rpc/ai_db_refresh_grants 补。
