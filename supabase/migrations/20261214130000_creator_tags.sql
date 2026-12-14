-- 达人标签（接管 360，达人建联计划第 1 步，1214.616）
-- creator_360  ：360「我的达人」导出的精简导入（只留 站点/用户名/店铺/360负责人/标签/最近更新）。
--               去掉：平台（恒 TIKTOK）、昵称（库里已有）、粉丝/获赞（获赞 99% 为 0）、跟进记录/贡献订单/贡献GMV（导出全空，系统自算）。
--               实测：样例 5,000 行 ×20 = 10 万行，本地 PG16 全字段 14MB、精简 10MB。
-- creator_tags ：BD 自定义群发标签（插件第二行），一行一个标签。
-- creator_tag_snapshot(site)：插件用的整站快照 {"site","at","n","c":{用户名:[当前归属, 360负责人, [标签...]]}}。
--               当前归属 = creator_ownership HANDLE（与归因同口径，按规则生成，插件不可改）。
create table if not exists public.creator_360 (
  site        text not null,
  handle      text not null,
  shop        text,
  owner       text,
  tag         text,
  updated_on  date,
  imported_at timestamptz not null default now(),
  primary key (site, handle)
);
alter table public.creator_360 enable row level security;
drop policy if exists "service role only" on public.creator_360;
create policy "service role only" on public.creator_360 for all to service_role using (true) with check (true);

create table if not exists public.creator_tags (
  site       text not null,
  handle     text not null,
  tag        text not null check (length(tag) between 1 and 20),
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (site, handle, tag)
);
alter table public.creator_tags enable row level security;
drop policy if exists "service role only" on public.creator_tags;
create policy "service role only" on public.creator_tags for all to service_role using (true) with check (true);

create or replace function public.creator_tag_snapshot(p_site text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with o as (
    select lower(match_key) as h, owner_bd from creator_ownership
    where country = p_site and key_type = 'HANDLE'
  ), s as (
    select handle as h, owner, nullif(tag, '') as tag from creator_360 where site = p_site
  ), t as (
    select handle as h, array_agg(tag order by created_at) as tags from creator_tags where site = p_site group by handle
  ), k as (
    select h from o union select h from s union select h from t
  )
  select jsonb_build_object(
    'site', p_site,
    'at', now(),
    'n', count(*),
    'c', coalesce(jsonb_object_agg(k.h, jsonb_build_array(
            o.owner_bd,
            s.owner,
            to_jsonb(array_remove(coalesce(t.tags, '{}') || array[s.tag], null))
          )), '{}'::jsonb)
  )
  from k
  left join o on o.h = k.h
  left join s on s.h = k.h
  left join t on t.h = k.h;
$$;
revoke all on function public.creator_tag_snapshot(text) from public, anon, authenticated;
grant execute on function public.creator_tag_snapshot(text) to service_role;
