-- 达人备注（插件卡片右侧三个点 → 备注，1231.859）：在 worker.js 之前执行一次
-- 只追加不改：每次保存一行，同一 站点+达人+归因人+归因起始日 以最新一行为准，text 为空 = 清掉；误删误改可从旧行找回。
create table if not exists notes (
  id integer primary key autoincrement,
  site text not null,
  handle text not null,
  owner text not null default '',   -- 写备注时的归因人；空 = 当时没有归因
  start text not null default '',   -- 写备注时该段归因的起始日；空 = 快照没给（只归过一个人）
  text text not null default '',
  by text not null,
  at integer not null
);
create index if not exists notes_site on notes (site, id);
