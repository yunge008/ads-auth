-- Shopee 开放平台接入第一步：应用凭据、店铺令牌、日广告费、字段样例（0102.877）。说明见 docs/SHOPEE_API.md。
-- 只新建 shopee_ 开头的表 + 1 个定时任务，不改现有表；先跑本文件，再 Publish。可重复执行。

create table if not exists public.shopee_app (
  id int primary key default 1 check (id = 1),
  partner_id bigint not null,
  partner_secret text not null,                 -- Live Partner Key；列名含 secret，AI 只读角色读不到
  key_until date,                               -- Partner Key 到期日，到期前发飞书
  notified_on date,
  updated_by text not null default '', updated_at timestamptz not null default now()
);
create table if not exists public.shopee_shops (
  shop_id bigint primary key,
  region text, shop_name text, status text,
  is_cb boolean, is_sip boolean, sip_primary bigint, merchant_id bigint,
  access_token text not null, refresh_token text not null,
  access_until timestamptz, refresh_until timestamptz, auth_until timestamptz,
  info jsonb not null default '{}',
  refreshing_at timestamptz, last_refresh_at timestamptz, last_error text,
  daily_on date, ads_from date, ads_error text,
  authorized_by text not null default '', authorized_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.shopee_ad_days (
  shop_id bigint not null references public.shopee_shops(shop_id) on delete cascade,
  day date not null,
  expense numeric not null, gmv numeric, clicks bigint, impressions bigint,
  raw jsonb not null, updated_at timestamptz not null default now(),
  primary key (shop_id, day)
);
-- 每店每个接口留最近一份返回（已去掉买家、地址、收款账号），用来定字段映射
create table if not exists public.shopee_samples (
  shop_id bigint not null references public.shopee_shops(shop_id) on delete cascade,
  api text not null, body jsonb not null, fetched_at timestamptz not null default now(),
  primary key (shop_id, api)
);

do $$ declare t text; begin
  foreach t in array array['shopee_app','shopee_shops','shopee_ad_days','shopee_samples'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
select public.ai_reader_refresh_grants();

-- 新加坡 04:42 刷新令牌 + 补最近 4 天广告费，04:52 只补失败的并发飞书。接在 reviews-nightly（04:10–04:38）后，不另外唤醒数据库
do $$
declare c text;
begin
  select command into c from cron.job where jobname = 'reviews-nightly';
  if c is null then raise exception '找不到定时任务 reviews-nightly'; end if;
  if c !~ '/api/public/hooks/reviews-cron' then raise exception '任务命令格式不认识，未改：%', c; end if;
  c := replace(replace(c, '/api/public/hooks/reviews-cron', '/api/public/hooks/shopee-cron'), '''reviews-nightly''', '''shopee-daily''');
  if exists (select 1 from cron.job where jobname = 'shopee-daily') then perform cron.unschedule('shopee-daily'); end if;
  perform cron.schedule('shopee-daily', '42,52 20 * * *', c);
end $$;

select jobname, schedule, active from cron.job where jobname = 'shopee-daily';
-- 回退：select cron.unschedule('shopee-daily'); drop table public.shopee_samples, public.shopee_ad_days, public.shopee_shops, public.shopee_app;
