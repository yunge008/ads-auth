-- 刻字单自动询问（负责人 2026-12-15，PH 试点，Cloudflare Worker engrave-ask 每分钟查新单）。
-- Worker 每天新加坡 07:45 调 /api/public/hooks/engrave-ask-token 取店铺短期令牌，用 x-engrave-ask-key 鉴权。
-- 跑完后执行：select ask_key from public.engrave_ask_settings; 把值填进 Cloudflare Worker engrave-ask 的 secret ENGRAVE_ASK_KEY。
create table if not exists public.engrave_ask_settings (
  id int primary key default 1 check (id = 1),
  ask_key text not null default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  shop_ids text[] not null default array['8646920450261288950'], -- 试点只开 ARTPHRO.PH
  updated_at timestamptz not null default now()
);
alter table public.engrave_ask_settings enable row level security; -- 无策略：只服务端（service role）可读
insert into public.engrave_ask_settings (id) values (1) on conflict (id) do nothing;
-- 换钥匙：update public.engrave_ask_settings set ask_key = replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''), updated_at = now();
