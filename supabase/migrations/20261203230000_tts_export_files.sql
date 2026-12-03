-- 店铺数据导出：导出文件存服务器 24 小时，任何电脑登录后可再下载（负责人 2026-12-03）
-- 文件放私有 Storage 桶 tts-exports，只经 Edge Function tts-export（管理员口令）发签名链接；元数据放 tts_export_runs。
-- 过期清理：tts-export 每次列出/保存记录时顺手删除过期文件与记录（无定时任务）。

insert into storage.buckets (id, name, public)
values ('tts-exports', 'tts-exports', false)
on conflict (id) do nothing;

create table if not exists public.tts_export_runs (
  id text primary key,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_by text,
  kind text not null,        -- 导出内容
  sites text[] not null default '{}',
  period text not null default '',
  log jsonb not null default '[]'::jsonb,   -- [{site,state,msg}]
  files jsonb not null default '[]'::jsonb  -- [{name,path,size}]
);
create index if not exists tts_export_runs_expires_idx on public.tts_export_runs (expires_at);
alter table public.tts_export_runs enable row level security;
revoke all on public.tts_export_runs from anon, authenticated;
