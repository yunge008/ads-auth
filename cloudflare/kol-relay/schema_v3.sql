-- 群发标签 + 全部群发历史（1231.856）：在 schema_v2.sql 之后执行一次，先于 worker.js
alter table touches add column label text;
create index if not exists touches_sent on touches (site, id) where status like '发送成功%';
