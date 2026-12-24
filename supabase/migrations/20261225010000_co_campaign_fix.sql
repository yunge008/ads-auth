-- GMV Max 日报报错 column "campaign_id" does not exist（1225.777）。
-- 原因：20261203140000（建 co_daily.campaign_id、co_campaign）一直没执行，而 20261222120000 的 gmv_daily_view 已经要读它们
--       → 站点下钻三个 TAB、「素材」「商品」全部报错。2026-12-25 只读核实：列、表均不存在。
-- 本文件只补缺的列和表，并删掉没人再调用的 6 参数旧函数；现用的 8 参数函数不动。20261203140000、20261203160000 不用再跑。
-- 执行后：新加坡 06:00 的达人出单同步开始写组 id（当天写今天 / 昨天 / 前天），更早日期显示「未记录组」。
-- 回退：alter table public.co_daily drop column campaign_id; drop table public.co_campaign;（页面会回到报错状态）
alter table public.co_daily add column if not exists campaign_id bigint;

create table if not exists public.co_campaign (
  advertiser_id bigint not null,
  campaign_id bigint not null,
  country text,
  name text,
  status text,
  seen_at timestamptz default now(),
  primary key (advertiser_id, campaign_id)
);
alter table public.co_campaign enable row level security;
revoke all on public.co_campaign from anon, authenticated;
grant select, insert, update, delete on public.co_campaign to service_role;

drop function if exists public.gmv_daily_view(date, date, text, text[], text, int);

notify pgrst, 'reload schema';
select public.ai_reader_refresh_grants();
