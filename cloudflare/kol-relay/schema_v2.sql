-- 任务包（1230.854）：在 schema.sql 之后执行一次
alter table touches add column pkg text;
create index if not exists touches_pkg on touches (pkg, at) where pkg is not null;
create table if not exists pkgs (id text primary key, site text not null, bd text not null, name text not null, message text not null, items text not null, n integer not null, created_at integer not null, expires_at integer not null, claimed_at integer, last_at integer, closed text, closed_at integer);
create index if not exists pkgs_bd on pkgs (bd, site, closed);
