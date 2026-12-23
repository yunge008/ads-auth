-- 达人建联第 3–5 步：定向计划管理 / 对话分析 / 重点达人（1223.743，负责人 2026-12-23）
-- 全部只读 TikTok：不建计划、不改计划、不发消息。数据由 Edge Function outreach-hub 每天新加坡 08:00–08:58 分步写入。
--
-- 表：
--   outreach_hub_shops    每店同步进度（一天一轮：计划 → 联盟订单 → 聊天）
--   tc_plans / tc_plan_products / tc_plan_creators   定向计划、计划内商品（佣金率来自接口）、计划内达人
--   aff_order_lines / aff_order_days                 联盟订单行（一单一 SKU 一内容一行）、每店每天读取核对（接口总数 vs 入库数）
--   im_convs / im_messages / im_texts                达人会话、消息、正文（同一句话只存一份）
--   key_creator_reminders 重点达人飞书提醒记录（防重复）
-- 例：下单 08-20、定向计划 T1（甲建）、当天归属乙 → aff_order_lines.tc_id=T1、owner_bd=乙；页面显示「计划 甲 · 归属 乙」。
-- 体量（估算，未核验）：订单行约 250B；消息约 100B + 去重正文；正文保留 180 天、订单行保留 180 天。

create table if not exists public.outreach_hub_shops (
  shop_id text primary key,
  day date,                                   -- 本轮日期（新加坡）
  done jsonb not null default '{}'::jsonb,    -- {"plans":true,"orders":true,"chat":true}
  state jsonb not null default '{}'::jsonb,   -- 各部分游标；聊天没读完时跨天续读
  fails jsonb not null default '{}'::jsonb,
  errors jsonb not null default '{}'::jsonb,  -- {"orders":"接口报错原文"}；成功后清掉
  ok_at jsonb not null default '{}'::jsonb,   -- 各部分最近一次完整读完的时间
  lock_until timestamptz,
  last_step_at timestamptz
);

create table if not exists public.tc_plans (
  tc_id text primary key,
  shop_id text not null,
  name text not null default '',
  type text,
  start_at timestamptz, end_at timestamptz, created_at timestamptz, updated_at timestamptz,
  live boolean not null default true,         -- 在接口「有效」列表里
  invited int, showcase int, content int, products int,
  has_sample boolean, sample_auto boolean,
  creator_bd text not null default '',        -- 计划建立人
  creator_src text not null default 'none',   -- name 计划名含全名 / alias 简称 / site 单负责人站点 / manual 管理员指定 / none 未登记
  sig text, detail_sig text,                  -- 列表特征 ≠ 明细特征 → 重读明细
  detail_at timestamptz, last_seen date
);
create index if not exists tc_plans_shop on public.tc_plans (shop_id, end_at);

create table if not exists public.tc_plan_products (
  tc_id text not null references public.tc_plans(tc_id) on delete cascade,
  product_id text not null, title text, rate int, ads_rate int, status text,
  primary key (tc_id, product_id)
);
create table if not exists public.tc_plan_creators (
  tc_id text not null references public.tc_plans(tc_id) on delete cascade,
  handle text not null, showcase int, content int, status text,
  primary key (tc_id, handle)
);
create index if not exists tc_plan_creators_handle on public.tc_plan_creators (handle);

create table if not exists public.aff_order_lines (
  order_id text not null, sku_id text not null, content_id text not null default '',
  shop_id text not null,
  order_date date not null,                   -- 店铺当地日期
  created_at timestamptz not null,
  product_id text not null default '', seller_sku text,
  handle text not null default '',            -- TAP 单接口不给达人名：按内容 ID 从 co_vid 补
  tc_id text, open_id text, campaign_id text,
  content_type text, status text, fully_return boolean not null default false,
  currency text, qty int not null default 0, price numeric,
  rate int, ads_rate int, partner_rate int,   -- 万分比，接口原值
  est_base numeric, est_comm numeric, est_ads numeric, est_partner numeric,
  act_base numeric, act_comm numeric, act_ads numeric, act_partner numeric,
  owner_bd text,                              -- 下单当天归属人；第一次写入后不再变
  read_at timestamptz not null default now(),
  primary key (order_id, sku_id, content_id)
);
create index if not exists aff_order_lines_day on public.aff_order_lines (order_date, shop_id);
create index if not exists aff_order_lines_handle on public.aff_order_lines (handle, order_date);

create table if not exists public.aff_order_days (
  shop_id text not null, day date not null, read_on date not null, api_total int, stored int,
  primary key (shop_id, day)
);

create table if not exists public.im_texts (id bigint primary key, content text not null);
create table if not exists public.im_convs (
  conv_id bigint primary key, shop_id text not null, handle text not null default '', creator_im_id text,
  last_at timestamptz, last_in_at timestamptz, last_out_at timestamptz
);
create index if not exists im_convs_handle on public.im_convs (handle);
create table if not exists public.im_messages (
  id bigint primary key, conv_id bigint not null, at timestamptz not null,
  who text not null,                          -- creator 达人 / shop 店铺 / system 平台通知
  type text not null, text_id bigint, ref text,   -- ref：计划 / 商品 / 申样单 ID
  bd text, src text                           -- 店铺消息：plugin 插件记录 / card 计划卡片 / none 未识别
);
create index if not exists im_messages_conv on public.im_messages (conv_id, at);
create index if not exists im_messages_at on public.im_messages (at) where who = 'shop';

create table if not exists public.key_creator_reminders (
  shop_id text not null, handle text not null, sent_at timestamptz not null default now(), owner_bd text,
  primary key (shop_id, handle, sent_at)
);

do $$ declare t text; begin
  foreach t in array array['outreach_hub_shops','tc_plans','tc_plan_products','tc_plan_creators','aff_order_lines','aff_order_days','im_texts','im_convs','im_messages','key_creator_reminders'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- 设置（页面「设置」子 TAB 改）
insert into public.outreach_settings (key, value, note) values
  ('key_creator', '{"days":30,"min_samples":1,"min_orders":10,"min_gmv":0,"mode":"and","remind":false,"remind_days":14,"quiet_days":14}', '重点达人：近 N 天发样 / 出单门槛、飞书提醒'),
  ('tc_plan', '{"expire_days":7,"aliases":{"llh":"林丽洪","cxt":"陈晓桃","li":"李汝华","lrh":"李汝华","lx":"林乐欣","llx":"林乐欣"}}', '定向计划：到期提醒天数、计划名里的 BD 简称')
on conflict (key) do nothing;

-- ── 同步进度 ─────────────────────────────────────────────────────────────
-- 认领 p_n 家当天没做完的店，锁 3 分钟；跨天自动开新一轮（聊天没读完的游标保留，接着读）
create or replace function public.oh_claim(p_day date, p_shops text[], p_n int, p_force boolean default false)
returns setof public.outreach_hub_shops language plpgsql set search_path = public as $$
begin
  insert into outreach_hub_shops(shop_id) select unnest(p_shops) on conflict do nothing;
  update outreach_hub_shops set day = p_day, done = '{}', fails = '{}', state = state - 'plans' - 'orders'
   where shop_id = any(p_shops) and (day is distinct from p_day or p_force) and (lock_until is null or lock_until < now());
  return query
  update outreach_hub_shops s set lock_until = now() + interval '3 minutes', last_step_at = now()
   where s.shop_id in (
     select x.shop_id from outreach_hub_shops x
      where x.shop_id = any(p_shops) and (x.lock_until is null or x.lock_until < now())
        and not (x.done @> '{"plans":true,"orders":true,"chat":true}')
      order by x.last_step_at nulls first, x.shop_id limit p_n for update skip locked)
  returning s.*;
end $$;

create or replace function public.oh_save(p_shop text, p_done jsonb, p_state jsonb, p_fails jsonb, p_errors jsonb, p_ok jsonb)
returns void language sql set search_path = public as $$
  update outreach_hub_shops set done = p_done, state = p_state, fails = p_fails, errors = p_errors, ok_at = ok_at || p_ok, lock_until = null
   where shop_id = p_shop;
$$;

-- ── 定向计划 ─────────────────────────────────────────────────────────────
-- 列表一页；建立人：管理员指定过的不覆盖
create or replace function public.oh_plans_put(p_shop text, p_day date, p_live boolean, p_items jsonb)
returns void language sql set search_path = public as $$
  insert into tc_plans as t (tc_id, shop_id, name, type, start_at, end_at, created_at, updated_at, live, invited, showcase, content, products, has_sample, sample_auto, creator_bd, creator_src, sig, last_seen)
  select distinct on (id) id, p_shop, coalesce(name, ''), type, to_timestamp(nullif(st, 0)), to_timestamp(nullif(en, 0)), to_timestamp(nullif(ct, 0)), to_timestamp(nullif(ut, 0)),
         p_live, invited, showcase, content, products, has_sample, sample_auto, coalesce(bd, ''), coalesce(src, 'none'), sig, p_day
    from jsonb_to_recordset(p_items) j(id text, name text, type text, st bigint, en bigint, ct bigint, ut bigint, invited int, showcase int, content int, products int,
         has_sample boolean, sample_auto boolean, bd text, src text, sig text)
  on conflict (tc_id) do update set name = excluded.name, type = excluded.type, start_at = excluded.start_at, end_at = excluded.end_at,
    created_at = coalesce(excluded.created_at, t.created_at), updated_at = excluded.updated_at, live = excluded.live,
    invited = excluded.invited, showcase = excluded.showcase, content = excluded.content, products = excluded.products,
    has_sample = excluded.has_sample, sample_auto = excluded.sample_auto, sig = excluded.sig, last_seen = excluded.last_seen,
    creator_bd = case when t.creator_src = 'manual' then t.creator_bd else excluded.creator_bd end,
    creator_src = case when t.creator_src = 'manual' then t.creator_src else excluded.creator_src end;
$$;
-- 有效列表读完：这轮没出现的 = 已结束 / 已取消
create or replace function public.oh_plans_close(p_shop text, p_day date)
returns void language sql set search_path = public as $$
  update tc_plans set live = false where shop_id = p_shop and live and last_seen < p_day;
$$;
-- 要读明细的计划：列表特征变了的 + 订单里出现但库里没有的（已结束的老计划，按 ID 查）
create or replace function public.oh_plans_todo(p_shop text, p_limit int default 200)
returns setof text language sql stable set search_path = public as $$
  (select tc_id from tc_plans where shop_id = p_shop and live and sig is distinct from detail_sig order by end_at limit p_limit)
  union
  (select distinct l.tc_id from aff_order_lines l where l.shop_id = p_shop and l.tc_id is not null
      and not exists (select 1 from tc_plans p where p.tc_id = l.tc_id) limit p_limit);
$$;
create or replace function public.oh_plan_detail(p_tc text, p_sig text, p_products jsonb, p_creators jsonb)
returns void language plpgsql set search_path = public as $$
begin
  delete from tc_plan_products where tc_id = p_tc;
  insert into tc_plan_products select distinct on (id) p_tc, id, title, rate, ads_rate, status
    from jsonb_to_recordset(p_products) j(id text, title text, rate int, ads_rate int, status text) where coalesce(id, '') <> '';
  delete from tc_plan_creators where tc_id = p_tc;
  insert into tc_plan_creators select distinct on (h) p_tc, h, sc, ct, status
    from jsonb_to_recordset(p_creators) j(h text, sc int, ct int, status text) where coalesce(h, '') <> '';
  update tc_plans set detail_sig = coalesce(p_sig, sig), detail_at = now() where tc_id = p_tc;
end $$;

-- ── 联盟订单 ─────────────────────────────────────────────────────────────
create or replace function public.oh_orders_put(p_shop text, p_items jsonb)
returns void language sql set search_path = public as $$
  insert into aff_order_lines as t (order_id, sku_id, content_id, shop_id, order_date, created_at, product_id, seller_sku, handle, tc_id, open_id, campaign_id,
    content_type, status, fully_return, currency, qty, price, rate, ads_rate, partner_rate, est_base, est_comm, est_ads, est_partner, act_base, act_comm, act_ads, act_partner, owner_bd, read_at)
  select distinct on (o, s, c) o, s, c, p_shop, d, to_timestamp(t), coalesce(p, ''), ss, coalesce(h, ''), tc, oc, ca, ctype, st, coalesce(ret, false), cur, coalesce(q, 0), price,
    rate, ads_rate, partner_rate, est_base, est_comm, est_ads, est_partner, act_base, act_comm, act_ads, act_partner, bd, now()
    from jsonb_to_recordset(p_items) j(o text, s text, c text, d date, t bigint, p text, ss text, h text, tc text, oc text, ca text, ctype text, st text, ret boolean, cur text,
      q int, price numeric, rate int, ads_rate int, partner_rate int, est_base numeric, est_comm numeric, est_ads numeric, est_partner numeric,
      act_base numeric, act_comm numeric, act_ads numeric, act_partner numeric, bd text)
  on conflict (order_id, sku_id, content_id) do update set status = excluded.status, fully_return = excluded.fully_return, qty = excluded.qty, price = excluded.price,
    handle = case when excluded.handle <> '' then excluded.handle else t.handle end, tc_id = excluded.tc_id, open_id = excluded.open_id, campaign_id = excluded.campaign_id,
    rate = excluded.rate, ads_rate = excluded.ads_rate, partner_rate = excluded.partner_rate,
    est_base = excluded.est_base, est_comm = excluded.est_comm, est_ads = excluded.est_ads, est_partner = excluded.est_partner,
    act_base = excluded.act_base, act_comm = excluded.act_comm, act_ads = excluded.act_ads, act_partner = excluded.act_partner,
    owner_bd = coalesce(t.owner_bd, excluded.owner_bd), read_at = now();
$$;
create or replace function public.oh_orders_day_done(p_shop text, p_day date, p_today date, p_total int)
returns int language sql set search_path = public as $$
  insert into aff_order_days values (p_shop, p_day, p_today, p_total, (select count(*) from aff_order_lines where shop_id = p_shop and order_date = p_day))
  on conflict (shop_id, day) do update set read_on = excluded.read_on, api_total = excluded.api_total, stored = excluded.stored
  returning stored;
$$;

-- 一行订单的口径（负责人 12-07）：有自然佣金 → 计佣金额 × 佣金率；没有自然、有广告佣金 → 计佣金额 × 广告佣金率；两个都有只算自然并标出。
-- 计佣金额 = 已结算用实际，没结算用预计；TAP 单的自然佣金率 = 机构佣金率。失效 = 取消 / 全退 / 无佣金资格，GMV 和佣金按 0。
create or replace view public.aff_order_calc with (security_invoker = true) as
select l.*, x.ok, x.nat_rate, x.nat_est, x.base, r.usd_rate,
  (x.nat_est > 0 and coalesce(l.est_ads, 0) > 0) as both_comm,
  case when x.ok then l.price * l.qty / r.usd_rate else 0 end as gmv_usd,
  case when x.ok then x.base / r.usd_rate else 0 end as base_usd,
  case when x.ok and x.nat_est > 0 then x.base * x.nat_rate / 10000 / r.usd_rate else 0 end as nat_usd,
  case when x.ok and not x.nat_est > 0 and coalesce(l.est_ads, 0) > 0 then x.base * coalesce(l.ads_rate, 0) / 10000 / r.usd_rate else 0 end as ads_usd,
  case when l.tc_id is not null then 'TC' when l.campaign_id is not null then 'TAP' when l.open_id is not null then 'OPEN' else 'OTHER' end as kind
from public.aff_order_lines l
left join public.gmv_exchange_rates r on r.currency = upper(l.currency) and r.enabled and r.usd_rate > 0
cross join lateral (select not l.fully_return and coalesce(upper(l.status), '') <> 'INELIGIBLE' as ok,
  coalesce(case when l.campaign_id is not null then coalesce(nullif(l.partner_rate, 0), l.rate) else l.rate end, 0) as nat_rate,
  coalesce(case when l.campaign_id is not null then coalesce(nullif(l.est_partner, 0), l.est_comm) else l.est_comm end, 0) as nat_est,
  coalesce(case when upper(l.status) = 'SETTLED' then l.act_base end, l.est_base, 0) as base) x;
revoke all on public.aff_order_calc from anon, authenticated;
grant select on public.aff_order_calc to service_role;

-- 汇总：计划 × 商品 × 达人 × 归属，只有出过单的组合；页面在这一份上切「按 PID / 按达人」。total = 订单行直接数，用来核对
create or replace function public.oh_order_combos(p_from date, p_to date)
returns jsonb language sql stable set search_path = public as $$
  with c as materialized (select * from aff_order_calc where order_date between p_from and p_to),
  g as (select shop_id, kind, coalesce(tc_id, campaign_id, '') plan, product_id, handle, coalesce(owner_bd, '') bd, count(*) n, count(*) filter (where ok) ok, sum(qty) filter (where ok) q,
      round(sum(gmv_usd), 2) gmv, round(sum(base_usd), 2) base, round(sum(nat_usd), 4) nat, round(sum(ads_usd), 4) ads, count(*) filter (where both_comm) both_n
    from c group by 1, 2, 3, 4, 5, 6)
  select jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(jsonb_build_array(shop_id, kind, plan, product_id, handle, bd, n, ok, coalesce(q, 0), coalesce(gmv, 0), coalesce(base, 0), coalesce(nat, 0), coalesce(ads, 0), both_n)), '[]') from g),
    'total', (select jsonb_build_object('n', count(*), 'ok', count(*) filter (where ok), 'gmv', coalesce(round(sum(gmv_usd), 2), 0), 'no_rate', count(*) filter (where usd_rate is null)) from c),
    'samples', (select coalesce(jsonb_agg(jsonb_build_array(shop_id, product_id, h, n)), '[]') from (
        select shop_id, coalesce(product_id, '') product_id, lower(creator_handle) h, count(*) n from sample_applications
         where creator_handle is not null and status in ('SHIPPED', 'CONTENT_PENDING', 'COMPLETED', 'OPS_COMPLETED', 'UNFULFILL_CANCELLED', 'OPS_FAILED')
           and coalesce(shipped_at, created_at) >= p_from and coalesce(shipped_at, created_at) < p_to + 1 group by 1, 2, 3) s),
    'days', (select coalesce(jsonb_agg(jsonb_build_array(shop_id, day, api_total, stored)), '[]') from aff_order_days where day between p_from and p_to and api_total is distinct from stored));
$$;

-- 某计划 × 商品 × 达人 下的内容（VID / 直播 / 橱窗）明细，页面点开时才查
create or replace function public.oh_order_vids(p_from date, p_to date, p_shop text, p_kind text, p_plan text, p_pid text, p_handle text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.gmv desc), '[]') from (
    select content_id, content_type, count(*) n, count(*) filter (where ok) ok, round(sum(gmv_usd), 2) gmv, round(sum(nat_usd + ads_usd), 2) comm, coalesce(owner_bd, '') bd
      from aff_order_calc where order_date between p_from and p_to and shop_id = p_shop and kind = p_kind and coalesce(tc_id, campaign_id, '') = p_plan and product_id = p_pid and handle = p_handle
     group by 1, 2, 7 order by 5 desc limit 200) t;
$$;

-- 佣金核对：我们按佣金率算的 vs 接口给的预计金额；计划里的佣金率 vs 订单行上的佣金率
create or replace function public.oh_comm_check(p_from date, p_to date)
returns jsonb language sql stable set search_path = public as $$
  with c as materialized (
    select c.*, case when c.nat_est > 0 then c.est_base * c.nat_rate / 10000 end calc_nat,
           case when c.est_ads > 0 then c.est_base * c.ads_rate / 10000 end calc_ads, pp.rate plan_rate
      from aff_order_calc c left join tc_plan_products pp on pp.tc_id = c.tc_id and pp.product_id = c.product_id
     where c.order_date between p_from and p_to),
  m as (select *, case when upper(currency) in ('JPY', 'VND') then 1 else 0.02 end tol from c)
  select jsonb_build_object(
    'shops', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from (
      select shop_id, count(*) n, count(calc_nat) nat, count(*) filter (where abs(calc_nat - nat_est) <= greatest(tol, 0.01 * nat_est)) nat_ok,
        round((percentile_cont(0.5) within group (order by (nat_est / nullif(calc_nat, 0))::float8))::numeric, 4) nat_ratio,
        count(calc_ads) ads, count(*) filter (where abs(calc_ads - est_ads) <= greatest(tol, 0.01 * est_ads)) ads_ok,
        round((percentile_cont(0.5) within group (order by (est_ads / nullif(calc_ads, 0))::float8))::numeric, 4) ads_ratio,
        count(*) filter (where both_comm) both_n, count(*) filter (where nat_est = 0 and coalesce(est_ads, 0) = 0) none_n,
        count(plan_rate) plan_n, count(*) filter (where plan_rate = rate) plan_ok
      from m group by 1) s),
    'both', (select coalesce(jsonb_agg(to_jsonb(b)), '[]') from (select shop_id, order_id, sku_id, order_date, product_id, handle, kind, coalesce(tc_id, campaign_id, open_id) plan, currency, est_base, nat_rate, nat_est, ads_rate, est_ads
      from m where both_comm order by order_date desc, order_id limit 500) b),
    'diff', (select coalesce(jsonb_agg(to_jsonb(b)), '[]') from (select shop_id, order_id, sku_id, order_date, product_id, handle, kind, coalesce(tc_id, campaign_id, open_id) plan, currency, est_base, nat_rate, nat_est, round(calc_nat, 2) calc_nat, ads_rate, est_ads, round(calc_ads, 2) calc_ads, rate, plan_rate
      from m where abs(calc_nat - nat_est) > greatest(tol, 0.01 * nat_est) or abs(calc_ads - est_ads) > greatest(tol, 0.01 * est_ads) or plan_rate <> rate order by order_date desc, order_id limit 500) b));
$$;

-- ── 聊天 ─────────────────────────────────────────────────────────────────
create or replace function public.oh_im_put(p_shop text, p_convs jsonb, p_msgs jsonb)
returns void language plpgsql set search_path = public as $$
begin
  insert into im_texts select distinct on (hashtextextended(x, 0)) hashtextextended(x, 0), x
    from (select j->>'x' x from jsonb_array_elements(p_msgs) j) t where x is not null on conflict do nothing;
  insert into im_messages (id, conv_id, at, who, type, text_id, ref)
  select distinct on (id) id, c, to_timestamp(t), w, y, hashtextextended(x, 0), r
    from jsonb_to_recordset(p_msgs) j(id bigint, c bigint, t bigint, w text, y text, x text, r text) on conflict (id) do nothing;
  insert into im_convs as v (conv_id, shop_id, handle, creator_im_id)
  select distinct on (id) id, p_shop, coalesce(h, ''), im from jsonb_to_recordset(p_convs) j(id bigint, h text, im text)
  on conflict (conv_id) do update set handle = case when excluded.handle <> '' then excluded.handle else v.handle end;
  update im_convs v set last_at = greatest(v.last_at, m.a), last_in_at = greatest(v.last_in_at, m.i), last_out_at = greatest(v.last_out_at, m.o)
    from (select c, max(to_timestamp(t)) filter (where w <> 'system') a, max(to_timestamp(t)) filter (where w = 'creator') i, max(to_timestamp(t)) filter (where w = 'shop') o
            from jsonb_to_recordset(p_msgs) j(c bigint, t bigint, w text) group by c) m where v.conv_id = m.c;
end $$;

-- 发送人识别：插件记录（同店同达人、内容相同、相差 ≤10 分钟）→ 计划卡片归计划建立人 → 未识别。近 10 天重算（插件记录每天 07:40 才到）
create or replace function public.oh_im_classify(p_shop text)
returns int language plpgsql set search_path = public as $$
declare n int;
begin
  with t as (
    select m.id, coalesce(p.bd, c.creator_bd) bd, case when p.bd is not null then 'plugin' when coalesce(c.creator_bd, '') <> '' then 'card' else 'none' end src
      from im_messages m join im_convs v on v.conv_id = m.conv_id and v.shop_id = p_shop
      left join im_texts x on x.id = m.text_id
      left join lateral (select o.bd from outreach_touches o where o.source = 'plugin' and o.result = 'sent' and o.shop_id = p_shop and o.creator_key = v.handle
          and o.touched_at between m.at - interval '10 minutes' and m.at + interval '10 minutes'
          and regexp_replace(o.content, '\s+', '', 'g') = regexp_replace(x.content, '\s+', '', 'g')
          order by abs(extract(epoch from o.touched_at - m.at)) limit 1) p on m.type = 'TEXT'
      left join tc_plans c on m.type = 'TARGET_COLLABORATION_CARD' and c.tc_id = m.ref
     where m.who = 'shop' and m.at > now() - interval '10 days' and (m.src is null or m.src = 'none'))
  update im_messages m set bd = nullif(t.bd, ''), src = t.src from t where m.id = t.id and (m.src is distinct from t.src or m.bd is distinct from nullif(t.bd, ''));
  get diagnostics n = row_count;
  return n;
end $$;

-- 对话分析。p_group = bd / month / tpl（同一句话发给 ≥5 个达人算模板）
-- 一个「触达」= 某 BD 在期内第一次给某达人发消息；回复 = 之后 7 天内达人的第一条消息；申样 / 出单 = 之后 14 天内（新加坡日期）
create or replace function public.oh_chat_stats(p_from date, p_to date, p_group text, p_shop text default null)
returns jsonb language sql stable set search_path = public as $$
  with m as materialized (
    select m.*, v.handle, v.shop_id, coalesce(m.bd, '') sender,
      case p_group when 'month' then to_char(m.at at time zone 'Asia/Singapore', 'YYYY-MM') when 'tpl' then m.text_id::text else '' end g
    from im_messages m join im_convs v on v.conv_id = m.conv_id
    where m.who = 'shop' and m.at >= (p_from::timestamp at time zone 'Asia/Singapore') and m.at < ((p_to + 1)::timestamp at time zone 'Asia/Singapore')
      and (p_shop is null or v.shop_id = p_shop) and (p_group <> 'tpl' or m.type = 'TEXT')),
  f as (select g, sender, conv_id, min(handle) handle, min(shop_id) shop_id, count(*) n, min(at) at from m group by 1, 2, 3),
  e as materialized (select f.*, (select min(r.at) from im_messages r where r.conv_id = f.conv_id and r.who = 'creator' and r.at > f.at and r.at <= f.at + interval '7 days') rep,
      exists (select 1 from tc_plan_creators k join tc_plans p on p.tc_id = k.tc_id where k.handle = f.handle and p.shop_id = f.shop_id and k.showcase > 0) sc,
      exists (select 1 from sample_applications s where s.shop_id = f.shop_id and s.creator_handle = f.handle and s.created_at > f.at and s.created_at <= f.at + interval '14 days') sm,
      exists (select 1 from aff_order_lines l where l.handle = f.handle and l.shop_id = f.shop_id and not l.fully_return and coalesce(upper(l.status), '') <> 'INELIGIBLE' and l.created_at > f.at and l.created_at <= f.at + interval '14 days') od
    from f),
  a as (select g, sender, sum(n) msgs, count(*) convs, count(rep) replied, percentile_cont(0.5) within group (order by extract(epoch from rep - at)) med,
      count(*) filter (where sc) sc, count(*) filter (where sm) sm, count(*) filter (where od) od from e group by 1, 2)
  select coalesce(jsonb_agg(jsonb_build_object('g', a.g, 'bd', sender, 'msgs', msgs, 'convs', convs, 'replied', replied, 'med_min', round((med / 60)::numeric), 'sc', sc, 'sm', sm, 'od', od,
      'text', case when p_group = 'tpl' then left(x.content, 1000) end) order by convs desc), '[]')
    from (select * from a where p_group <> 'tpl' or convs >= 5 order by convs desc limit 500) a left join im_texts x on p_group = 'tpl' and x.id::text = a.g;
$$;

-- 某达人的对话（只读，最近 300 条）
create or replace function public.oh_chat_creator(p_handle text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.at desc, t.id desc), '[]') from (
    select m.id::text id, v.shop_id, m.at, m.who, m.type, m.ref, m.bd, m.src, x.content
      from im_convs v join im_messages m on m.conv_id = v.conv_id left join im_texts x on x.id = m.text_id
     where v.handle = lower(p_handle) order by m.at desc, m.id desc limit 300) t;
$$;

-- 对话分析按达人查申样单
create index if not exists sample_applications_handle on public.sample_applications (creator_handle, created_at);

-- ── 重点达人 ─────────────────────────────────────────────────────────────
-- 窗口 = 昨天往回 N 天。发样 = 寄出的样品订单数；出单 = 有效联盟订单数（取消 / 全退不算）。门槛 0 = 不看这一项
create or replace function public.oh_key_creators(p_days int, p_samples int, p_orders int, p_gmv numeric, p_mode text)
returns jsonb language sql stable set search_path = public as $$
  with w as (select (now() at time zone 'Asia/Singapore')::date - p_days d0, (now() at time zone 'Asia/Singapore')::date d1),
  s as (select shop_id, lower(creator_handle) h, count(distinct coalesce(order_id, application_id)) n, max(coalesce(shipped_at, created_at)) last_at from sample_applications, w
         where creator_handle is not null and status in ('SHIPPED', 'CONTENT_PENDING', 'COMPLETED', 'OPS_COMPLETED', 'UNFULFILL_CANCELLED', 'OPS_FAILED')
           and coalesce(shipped_at, created_at) >= (d0::timestamp at time zone 'Asia/Singapore') and coalesce(shipped_at, created_at) < (d1::timestamp at time zone 'Asia/Singapore') group by 1, 2),
  o as (select shop_id, handle h, count(distinct order_id) n, sum(gmv_usd) gmv, sum(nat_usd + ads_usd) comm, max(order_date) last_d from aff_order_calc, w
         where ok and handle <> '' and order_date >= d0 and order_date < d1 group by 1, 2),
  j as (select coalesce(s.shop_id, o.shop_id) shop_id, coalesce(s.h, o.h) h, coalesce(s.n, 0) sn, s.last_at s_last, coalesce(o.n, 0) od, coalesce(o.gmv, 0) gmv, coalesce(o.comm, 0) comm, o.last_d
          from s full join o on o.shop_id = s.shop_id and o.h = s.h),
  k as (select * from j where case when p_samples <= 0 and p_orders <= 0 and p_gmv <= 0 then false
      when p_mode = 'or' then (p_samples > 0 and sn >= p_samples) or (p_orders > 0 and od >= p_orders) or (p_gmv > 0 and gmv >= p_gmv)
      else sn >= p_samples and od >= p_orders and gmv >= p_gmv end)
  select coalesce(jsonb_agg(jsonb_build_object('shop_id', k.shop_id, 'h', k.h, 'samples', sn, 'sample_at', s_last, 'orders', od, 'gmv', round(gmv, 2), 'comm', round(comm, 2), 'order_at', last_d,
      'plans', p.n, 'plan_end', p.en, 'in_at', v.last_in_at, 'out_at', v.last_out_at, 'in_text', v.txt, 'reminded', r.at) order by gmv desc, k.h), '[]')
    from k
    left join lateral (select count(*) n, min(t.end_at) en from tc_plan_creators c join tc_plans t on t.tc_id = c.tc_id where c.handle = k.h and t.shop_id = k.shop_id and t.live and coalesce(c.status, 'NORMAL') = 'NORMAL') p on true
    left join lateral (select c.last_in_at, c.last_out_at, (select left(x.content, 200) from im_messages m join im_texts x on x.id = m.text_id where m.conv_id = c.conv_id and m.who = 'creator' order by m.at desc limit 1) txt
        from im_convs c where c.handle = k.h and c.shop_id = k.shop_id order by c.last_at desc nulls last limit 1) v on true
    left join lateral (select max(sent_at) at from key_creator_reminders q where q.shop_id = k.shop_id and q.handle = k.h) r on true;
$$;

-- 清理：订单行、聊天 180 天；没有消息引用的正文一起删。每天全部店做完后跑一次
create or replace function public.oh_purge()
returns jsonb language plpgsql set search_path = public as $$
declare a int; b int; c int;
begin
  delete from aff_order_lines where order_date < current_date - 180; get diagnostics a = row_count;
  delete from aff_order_days where day < current_date - 180;
  delete from im_messages where at < now() - interval '180 days'; get diagnostics b = row_count;
  if b > 0 then
    delete from im_texts x where not exists (select 1 from im_messages m where m.text_id = x.id); get diagnostics c = row_count;
  end if;
  return jsonb_build_object('orders', a, 'messages', b, 'texts', coalesce(c, 0));
end $$;
create index if not exists im_messages_text on public.im_messages (text_id) where text_id is not null;

do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'oh\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- 看一下建好了没有：应返回 10
select count(*) as tables from information_schema.tables where table_schema = 'public'
  and table_name in ('outreach_hub_shops','tc_plans','tc_plan_products','tc_plan_creators','aff_order_lines','aff_order_days','im_texts','im_convs','im_messages','key_creator_reminders');
-- 回退：定时任务停掉即可（20261223170000 文件末尾），新表不影响任何现有页面
