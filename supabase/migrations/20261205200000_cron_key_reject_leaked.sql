-- 安全扫描 Warning「Committed cron key bypasses the Feishu read gate」：
-- 历史 migration 20260605144834 明文写过 gmv_max_cron_secret 初始值；vault 已于 2026-11-24 轮换（ROADMAP G4）。
-- 这里在校验函数里再显式拒绝该初始值（只存它的 sha256，不再写明文），即使 vault 被误恢复成旧值也不能用它过关。
-- 不改 vault、不改调用方；当前 vault 里的新密钥照常通过。
create or replace function public.verify_gmv_cron_key(_key text)
returns boolean
language sql
stable
security definer
set search_path = public, vault, pg_catalog
as $$
  select coalesce(length(_key), 0) >= 32
     and encode(sha256(convert_to(_key, 'UTF8')), 'hex')
         <> 'ee8345d1359efa44226b6eca6c3d88aea76883cf6fbd85644654152b0da795e0'
     and exists (
       select 1 from vault.decrypted_secrets
       where name = 'gmv_max_cron_secret' and decrypted_secret = _key
     );
$$;

revoke all on function public.verify_gmv_cron_key(text) from public, anon, authenticated;
grant execute on function public.verify_gmv_cron_key(text) to service_role;
