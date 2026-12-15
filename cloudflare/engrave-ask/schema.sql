-- D1 `engrave_ask`（Worker engrave-ask）
create table if not exists cfg (k text primary key, v text, at integer);
create table if not exists ask (
  order_id text primary key, shop_id text, site text, create_time integer, buyer_uid text,
  skus text, groups text, state text, reason text, conv_id text, msg text,
  first_at integer, done_at integer, logged integer default 0);
create index if not exists ask_state on ask(state, first_at);
create index if not exists ask_logged on ask(logged, state);
create table if not exists runlog (at integer primary key, seen integer, queued integer, done integer, logged integer, err text);
