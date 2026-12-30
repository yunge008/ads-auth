-- 达人群发：账号首次改密码 + FastMoss 达人库 + 任务包 + 站点内重叠（1230.854，负责人 2026-12-30）
-- 口径见 docs/OUTREACH_PACKAGES.md。先跑本 SQL，再部署函数。可重复执行。

-- ① 账号：首次登录改密码；清掉明文密码（只清与加密值一致的行，两者不一致的保留，避免有人登不进去）
alter table public.app_accounts add column if not exists must_change boolean not null default false;
alter table public.app_accounts add column if not exists pwd_changed_at timestamptz;
update public.app_accounts set passcode = null
 where passcode is not null and passcode_hash = encode(sha256(convert_to(passcode, 'UTF8')), 'hex');

-- ② FastMoss 达人库：按 地区 + 用户名 一行；原表的其余列存 d，键 = 该地区的列号
create table if not exists public.fm_regions (
  region text primary key,
  cols jsonb not null default '[]'::jsonb,      -- [{"k":"c1","name":"粉丝数","type":"n"}]，n 数字 / t 文字
  file_name text, rows int, imported_at timestamptz, imported_by text
);
create table if not exists public.fm_creators (
  region text not null, handle text not null, nickname text not null default '',
  d jsonb not null default '{}'::jsonb,
  imported_at timestamptz not null default now(),
  primary key (region, handle)
);

-- ③ 任务包：一条明细 = 一个达人；locked 期间同站点同一达人只能在一个包里
create table if not exists public.outreach_packages (
  id uuid primary key default gen_random_uuid(),
  site text not null, shop_id text not null, bd text not null, name text not null, message text not null,
  filters jsonb, total int not null default 0,
  state text not null default 'open' check (state in ('open', 'claimed', 'done', 'expired', 'cancelled')),
  created_by text not null, created_at timestamptz not null default now(), expires_at timestamptz not null,
  claimed_at timestamptz, last_at timestamptz, closed_at timestamptz
);
create index if not exists outreach_packages_live on public.outreach_packages (site, state);
create table if not exists public.outreach_package_items (
  package_id uuid not null references public.outreach_packages (id) on delete cascade,
  site text not null, handle text not null, nickname text not null default '', seq int not null,
  result text check (result in ('sent', 'blocked', 'failed')), reason text, at timestamptz,
  locked boolean not null default true,
  primary key (package_id, handle)
);
create unique index if not exists outreach_package_items_lock on public.outreach_package_items (site, handle) where locked;
create index if not exists outreach_package_items_sent on public.outreach_package_items (site, handle, at) where result = 'sent';
create index if not exists outreach_touches_shop on public.outreach_touches (shop_id, creator_key, touched_at) where result = 'sent';

do $$ declare t text; begin
  foreach t in array array['fm_regions', 'fm_creators', 'outreach_packages', 'outreach_package_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- 条件：[{"k":"c1","op":"ge|le|has","v":"10000"}]；该列没有值 = 不满足
create or replace function public.fm_ok(p_d jsonb, p_conds jsonb) returns boolean
language sql immutable as $$
  select not exists (
    select 1 from jsonb_array_elements(coalesce(p_conds, '[]'::jsonb)) c
    where not coalesce(case c->>'op'
      when 'ge' then case when jsonb_typeof(p_d->(c->>'k')) = 'number' then (p_d->>(c->>'k'))::numeric >= (c->>'v')::numeric end
      when 'le' then case when jsonb_typeof(p_d->(c->>'k')) = 'number' then (p_d->>(c->>'k'))::numeric <= (c->>'v')::numeric end
      when 'has' then position(lower(c->>'v') in lower(p_d->>(c->>'k'))) > 0
    end, false));
$$;

-- 筛选结果 + 能不能发。reason 依次取第一个命中的：
--   own  归属其他同事：归属人今天仍负责该站点，且在 90 天保护期内（离岗 / 过期的归属不挡，只显示）
--   lock 已在进行中的任务包里
--   reply 达人已回复，等人工接
--   cool 该店铺最近联系过，未满冷却天数（群发记录、任务包、每日聊天同步三处取最近一次）
create or replace function public.fm_match(p_region text, p_site text, p_shop text, p_bd text, p_days int, p_q text, p_conds jsonb)
returns table (handle text, nickname text, d jsonb, owner text, last_out timestamptz, lock_bd text, reason text)
language sql stable security definer set search_path = public as $$
  with today as (select (now() at time zone 'Asia/Singapore')::date as d0),
  duty as (
    select distinct staff_name from staff_site_permissions, today
    where upper(country) = p_site and start_date <= d0 and (end_date is null or end_date >= d0)
  ), m as materialized (
    select c.handle, c.nickname, c.d from fm_creators c
    where c.region = p_region
      and (coalesce(p_q, '') = '' or position(lower(p_q) in c.handle) > 0 or position(lower(p_q) in lower(c.nickname)) > 0)
      and fm_ok(c.d, p_conds)
  ), o as (
    select lower(match_key) as h, max(owner_bd) as bd,
           bool_or(owner_bd in (select staff_name from duty) and owner_last_register_date + 90 >= (select d0 from today)) as prot
    from creator_ownership where key_type = 'HANDLE' and country = p_site group by 1
  ), l as (
    select i.handle as h, p.bd from outreach_package_items i join outreach_packages p on p.id = i.package_id where i.site = p_site and i.locked
  ), t as (
    select h, max(at) as at from (
      select creator_key as h, touched_at as at from outreach_touches where shop_id = p_shop and result = 'sent'
      union all select handle, at from outreach_package_items where site = p_site and result = 'sent'
      union all select handle, last_out_at from im_convs where shop_id = p_shop and last_out_at is not null
    ) x group by h
  ), r as (
    select handle as h, max(last_in_at) as at_in, max(last_out_at) as at_out from im_convs where shop_id = p_shop group by 1
  )
  select m.handle, m.nickname, m.d, o.bd, t.at, l.bd,
    case when o.prot and o.bd is distinct from p_bd then 'own'
         when l.h is not null then 'lock'
         when r.at_in is not null and r.at_in >= coalesce(greatest(r.at_out, t.at), '-infinity') then 'reply'
         when t.at > now() - make_interval(days => p_days) then 'cool' end
  from m left join o on o.h = m.handle left join l on l.h = m.handle left join t on t.h = m.handle left join r on r.h = m.handle;
$$;

-- 一页结果 + 各类人数。p_sort 列号，p_only = 只看可发
create or replace function public.fm_page(p_region text, p_site text, p_shop text, p_bd text, p_days int, p_q text, p_conds jsonb,
  p_sort text, p_asc boolean, p_only boolean, p_offset int, p_limit int) returns jsonb
language sql stable security definer set search_path = public as $$
  with x as materialized (select * from fm_match(p_region, p_site, p_shop, p_bd, p_days, p_q, p_conds)),
  s as (
    select x.*, row_number() over (order by
      case when not p_asc and jsonb_typeof(d->p_sort) = 'number' then (d->>p_sort)::numeric end desc nulls last,
      case when p_asc and jsonb_typeof(d->p_sort) = 'number' then (d->>p_sort)::numeric end asc nulls last, handle) as rn
    from x where not p_only or reason is null
  )
  select jsonb_build_object(
    'total', (select count(*) from x), 'free', (select count(*) from x where reason is null),
    'counts', (select coalesce(jsonb_object_agg(reason, n), '{}'::jsonb) from (select reason, count(*) n from x where reason is not null group by 1) c),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('handle', handle, 'nickname', nickname, 'd', d, 'owner', owner, 'last_out', last_out, 'lock_bd', lock_bd, 'reason', reason) order by rn), '[]'::jsonb)
             from s where rn > p_offset and rn <= p_offset + p_limit));
$$;

-- 生成任务包：取当前排序下可发的前 p_n 人（p_skip = 手动去掉的）。同站点串行，锁由唯一索引兜底。
create or replace function public.pkg_create(p_region text, p_site text, p_shop text, p_bd text, p_days int, p_q text, p_conds jsonb,
  p_sort text, p_asc boolean, p_n int, p_skip text[], p_name text, p_message text, p_by text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_n int;
begin
  if p_n is null or p_n < 1 or p_n > 500 then raise exception '每包 1–500 人'; end if;
  perform pg_advisory_xact_lock(hashtext('pkg_create'));
  if (select count(*) from outreach_packages where bd = p_bd and state = 'open' and expires_at > now()) >= 2 then
    raise exception '% 已有 2 个未使用的任务包，先使用或取消', p_bd;
  end if;
  insert into outreach_packages (site, shop_id, bd, name, message, filters, created_by, expires_at)
  values (p_site, p_shop, p_bd, p_name, p_message, jsonb_build_object('q', p_q, 'conds', p_conds, 'sort', p_sort, 'asc', p_asc), p_by, now() + interval '24 hours')
  returning id into v_id;
  insert into outreach_package_items (package_id, site, handle, nickname, seq)
  select v_id, p_site, y.handle, y.nickname, y.rn from (
    select x.handle, x.nickname, row_number() over (order by
      case when not p_asc and jsonb_typeof(x.d->p_sort) = 'number' then (x.d->>p_sort)::numeric end desc nulls last,
      case when p_asc and jsonb_typeof(x.d->p_sort) = 'number' then (x.d->>p_sort)::numeric end asc nulls last, x.handle) as rn
    from fm_match(p_region, p_site, p_shop, p_bd, p_days, p_q, p_conds) x
    where x.reason is null and not (x.handle = any (coalesce(p_skip, '{}')))
  ) y where y.rn <= p_n;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception '没有可发的达人'; end if;
  update outreach_packages set total = v_n where id = v_id;
  return (select jsonb_build_object('pkg', to_jsonb(p), 'items', (select jsonb_agg(jsonb_build_array(handle, nickname) order by seq) from outreach_package_items where package_id = v_id))
          from outreach_packages p where id = v_id);
end $$;

-- 按中转回报的状态更新任务包；关闭（发完 / 过期 / 取消）后放开全部达人。已发成功的不会被后面的失败覆盖
create or replace function public.pkg_apply(p_id uuid, p_state text, p_claimed timestamptz, p_last timestamptz, p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  update outreach_package_items i set result = e.r, reason = e.why, at = e.at
    from (select x->>0 as h, x->>1 as r, x->>2 as why, (x->>3)::timestamptz as at from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x) e
   where i.package_id = p_id and i.handle = e.h and i.result is distinct from 'sent';
  update outreach_packages set state = p_state, claimed_at = coalesce(p_claimed, claimed_at), last_at = coalesce(p_last, last_at),
         closed_at = case when p_state in ('done', 'expired', 'cancelled') then coalesce(closed_at, now()) end
   where id = p_id;
  if p_state in ('done', 'expired', 'cancelled') then
    update outreach_package_items set locked = false where package_id = p_id and locked;
  end if;
end $$;

-- ④ 站点内重叠：同一店铺同一达人，在冷却天数内被 2 个以上 BD 成功联系；p_bd 非空 = 只看涉及自己的
create or replace function public.touch_overlaps(p_from date, p_to date, p_shop text, p_bd text, p_days jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  with t as (
    select shop_id, creator_key, coalesce(username, creator_key) as username, bd, touched_at, content,
           coalesce((p_days->>shop_id)::int, 14) as cd
    from outreach_touches
    where result = 'sent' and touch_date between p_from - 90 and p_to and (p_shop is null or shop_id = p_shop)
  ), hit as (
    select distinct a.shop_id, a.creator_key from t a join t b
      on b.shop_id = a.shop_id and b.creator_key = a.creator_key and b.bd <> a.bd
     and a.touched_at >= b.touched_at and a.touched_at - b.touched_at < make_interval(days => a.cd)
    where (a.touched_at at time zone 'Asia/Singapore')::date between p_from and p_to
      and (p_bd is null or p_bd in (a.bd, b.bd))
  )
  select coalesce(jsonb_agg(g order by g->>'last' desc), '[]'::jsonb) from (
    select jsonb_build_object('shop_id', h.shop_id, 'handle', max(t.username), 'bds', count(distinct t.bd), 'last', max(t.touched_at),
      'list', jsonb_agg(jsonb_build_array(t.bd, t.touched_at, t.content) order by t.touched_at)) as g
    from hit h join t on t.shop_id = h.shop_id and t.creator_key = h.creator_key group by h.shop_id, h.creator_key limit 1000) z;
$$;

do $$ declare f text; begin
  foreach f in array array['fm_ok(jsonb,jsonb)', 'fm_match(text,text,text,text,int,text,jsonb)', 'fm_page(text,text,text,text,int,text,jsonb,text,boolean,boolean,int,int)',
    'pkg_create(text,text,text,text,int,text,jsonb,text,boolean,int,text[],text,text,text)', 'pkg_apply(uuid,text,timestamptz,timestamptz,jsonb)', 'touch_overlaps(date,date,text,text,jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

select public.ai_reader_refresh_grants();
notify pgrst, 'reload schema';

-- 还留着明文的账号（明文与加密值不一致）：在 设置 → 账号管理 重设一次密码即可清掉
select name, active from public.app_accounts where passcode is not null;
