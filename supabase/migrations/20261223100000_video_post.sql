-- 视频发布（1223.741，负责人 2026-12-23）：自有号（官号 / 渠道号）定时发布挂车视频。只新建 vp_ 开头的表，不改任何已有表。
-- 令牌列名都含 token：只读通道 ai_reader_refresh_grants 会自动跳过；浏览器端读不到（RLS 开、无 policy，只有服务端 service_role 可读写）。

-- 已授权的 TikTok 账号
create table if not exists public.vp_accounts (
  id uuid primary key default gen_random_uuid(),
  app_code text not null references public.tts_apps(code),
  open_id text not null,
  username text not null default '',
  avatar_url text,
  user_type text,
  region text,
  granted_scopes text[] not null default '{}',
  access_token text not null,
  refresh_token text not null,
  access_expires_at timestamptz,
  refresh_expires_at timestamptz,
  last_error text,
  daily_limit int check (daily_limit between 1 and 100),
  last_quota text,
  authorized_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (app_code, open_id)
);

-- 授权链接的一次性校验码（30 分钟有效）
create table if not exists public.vp_oauth_states (
  state_token text primary key,
  app_code text not null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  used_at timestamptz
);

-- 上传会话：分片上传凭证 + 上传完得到的 file_id（file_id 只存服务端，浏览器只拿 id）
create table if not exists public.vp_uploads (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.vp_accounts(id) on delete cascade,
  file_name text not null,
  mime text not null,
  size_bytes bigint not null check (size_bytes > 0),
  chunks int not null check (chunks between 1 and 100),
  chunks_done int not null default 0,
  upload_url text,
  upload_token text,
  file_id text,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists vp_uploads_account on public.vp_uploads (account_id);

-- 发布任务
create table if not exists public.vp_jobs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references public.vp_accounts(id) on delete set null,
  username text not null default '',
  client_key uuid not null unique, -- 每次填表一个：重复提交同一张表单只会成功一次
  upload_id uuid unique references public.vp_uploads(id) on delete set null,
  file_id text not null,
  file_name text not null default '',
  duration_ms int,
  mode text not null check (mode in ('now', 'schedule')),
  status text not null check (status in ('prechecking','blocked','ready','scheduled','publishing','processing','published','failed','unknown','missed','cancelled')),
  scheduled_at timestamptz,
  caption text not null default '',
  product_id text not null,
  product_title text not null default '',
  product_image text,
  anchor_title text not null,
  cover_uri text,
  cover_ms int,
  thumb text,
  music_id text,
  music_title text,
  is_ai boolean not null default false,
  precheck_task_id text,
  precheck jsonb,
  video_id text,
  error text,
  publish_started_at timestamptz,
  published_at timestamptz,
  published_by text,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (mode = 'now' or scheduled_at is not null)
);
create index if not exists vp_jobs_account on public.vp_jobs (account_id);
create index if not exists vp_jobs_created on public.vp_jobs (created_at desc);
create index if not exists vp_jobs_open on public.vp_jobs (scheduled_at)
  where status in ('prechecking','scheduled','publishing','processing');

-- 常用标签组
create table if not exists public.vp_tag_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  tags text[] not null default '{}',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- 抢占一条去发布：锁账号行 → 数当日名额 → 改状态，一个事务完成，同一条不会发两次、名额不会超。
-- p_kind：cron = 只发到点的定时任务；auto = 「立即发布」预审刚过；user = 页面上手动点。返回 ok / busy / limit
create or replace function public.vp_claim(p_id uuid, p_kind text, p_limit int, p_by text)
returns text language plpgsql set search_path = public as $$
declare
  j public.vp_jobs;
  can boolean;
  day0 timestamptz := date_trunc('day', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore';
begin
  perform 1 from public.vp_accounts where id = (select account_id from public.vp_jobs where id = p_id) for update;
  if not found then return 'busy'; end if;
  select * into j from public.vp_jobs where id = p_id for update;
  if j.account_id is null or j.precheck #>> '{violation,status}' is distinct from 'SUCCESS' then return 'busy'; end if;
  can := case p_kind
    when 'cron' then j.status = 'scheduled' and j.scheduled_at <= now()
    when 'auto' then j.status = 'ready' and j.mode = 'now'
    when 'user' then j.status in ('ready', 'scheduled', 'missed')
    else false end;
  if not can then return 'busy'; end if;
  if p_limit is not null and p_limit <= (
    select count(*) from public.vp_jobs where account_id = j.account_id and status in ('publishing','processing','published','unknown')
      and publish_started_at >= day0 and publish_started_at < day0 + interval '1 day') then return 'limit'; end if;
  update public.vp_jobs set status = 'publishing', publish_started_at = now(), published_by = p_by, error = null, updated_at = now() where id = p_id;
  return 'ok';
end $$;

-- 断开账号：与 vp_claim 抢同一把锁，不会取消掉刚开始发的。返回正在发布的条数（>0 = 没断开）
create or replace function public.vp_disconnect(p_id uuid)
returns int language plpgsql set search_path = public as $$
declare n int;
begin
  perform 1 from public.vp_accounts where id = p_id for update;
  select count(*) into n from public.vp_jobs where account_id = p_id and status in ('publishing','processing');
  if n > 0 then return n; end if;
  update public.vp_jobs set status = 'cancelled', error = '账号已断开', updated_at = now()
    where account_id = p_id and status in ('prechecking','ready','scheduled','missed');
  delete from public.vp_accounts where id = p_id;
  return 0;
end $$;
revoke all on function public.vp_claim(uuid, text, int, text), public.vp_disconnect(uuid) from public, anon, authenticated;
grant execute on function public.vp_claim(uuid, text, int, text), public.vp_disconnect(uuid) to service_role;

do $$
declare t text;
begin
  foreach t in array array['vp_accounts','vp_oauth_states','vp_uploads','vp_jobs','vp_tag_groups'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- 回退（先跑 20261223110000 的回退停定时，再跑这段；会删掉授权和全部发布记录，不影响其他功能）：
-- drop function if exists public.vp_claim(uuid, text, int, text), public.vp_disconnect(uuid);
-- drop table if exists public.vp_jobs, public.vp_uploads, public.vp_oauth_states, public.vp_tag_groups, public.vp_accounts;
