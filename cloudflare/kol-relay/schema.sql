create table if not exists tag_ops (id integer primary key autoincrement, site text not null, handle text not null, tag text not null, remove integer not null default 0, by text not null, at integer not null, synced_at integer);
create table if not exists touches (id integer primary key autoincrement, site text not null, shop_id text not null, handle text not null, status text not null, detail text, content text, owner text, by text not null, at integer not null, synced_at integer, unique (by, shop_id, handle, at));
create index if not exists touches_unsynced on touches (synced_at);
