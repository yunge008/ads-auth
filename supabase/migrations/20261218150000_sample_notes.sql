-- 申样备注（1218.690，负责人 2026-12-18：申样审核 TAB 去掉「理由」列，改为可输入保存的「备注」列；审核通过后「寄样跟踪」也显示这列）
-- 必须在 20261218130000_sample_applications.sql 之后跑（20261218140000 前后都行）。
--
-- 备注存在申样单表 sample_applications（一张申样单一行），跟着申样单走：
--   note 备注原文 · note_by 最后修改的登录账号 · note_at 最后修改时间（清空备注也记时间，用来把「已清空」同步给其他人）
-- 申样审核一行 = 一个达人（可能有多张申样单 / 多个 SKU）：在这一行写的备注同时写进该达人这几张申样单。
-- 寄样跟踪一行 = 一张申样单：只读显示同一份备注。
-- 例：审核页 @abc 申了 SKU-807、SKU-333 两张单，写「先寄 807，333 等补货」→ 两张单 note 都是这句；
--     批了 807 → 寄样跟踪 807 那行显示这句；333 之后再批，它那行也显示这句。
-- 原「理由」列 = 页面按勾选条件算出的分类原因（如「履约率 < 85%」），从不落库、不传 TikTok，本 SQL 不涉及。
-- 每晚 / 预拉写申样单（sample_cache_append、sample_apps_track）都不碰这三列，备注不会被覆盖。

alter table public.sample_applications
  add column if not exists note text,
  add column if not exists note_by text,
  add column if not exists note_at timestamptz;

-- 写备注：p_ids = 该达人这一行的申样单 ID；p_note 空 = 清空。
-- 库里还没有的单（只在网页现读到、尚未写进库）先插一行待审，下一次读取会补全状态与显示行。
create or replace function public.sample_note_set(p_shop text, p_ids text[], p_note text, p_by text)
returns int language plpgsql as $$
declare n int;
begin
  insert into public.sample_applications as a (application_id, shop_id, status, note, note_by, note_at)
  select distinct id, p_shop, 'PENDING', nullif(btrim(coalesce(p_note, '')), ''), p_by, now()
    from unnest(coalesce(p_ids, '{}'::text[])) id
   where id ~ '^\d+$'
  on conflict (application_id) do update set note = excluded.note, note_by = excluded.note_by, note_at = excluded.note_at
   where a.shop_id = p_shop;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.sample_note_set(text, text[], text, text) from public, anon, authenticated;
grant execute on function public.sample_note_set(text, text[], text, text) to service_role;

select count(*) filter (where note is not null) as with_note, count(*) as total from public.sample_applications;
-- 回退：页面在列缺失时照旧显示（备注列为空、保存报「SQL 未执行」）；三列与函数可留着
