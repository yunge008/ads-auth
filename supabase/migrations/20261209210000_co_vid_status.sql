-- 达人出单素材投放状态（1209.597）：GMV Max 报表 creative_delivery_status，每小时同步时写入当前值
-- 取值：IN_QUEUE / LEARNING / DELIVERING / NOT_DELIVERING / AUTHORIZATION_NEEDED / EXCLUDED / UNAVAILABLE / REJECTED / NOT_ACTIVE
create table if not exists public.co_vid_status (
  advertiser_id bigint not null,
  vid           bigint not null,
  status        text not null,
  updated_at    timestamptz not null default now(),
  primary key (advertiser_id, vid)
);
create index if not exists co_vid_status_vid on public.co_vid_status (vid);
alter table public.co_vid_status enable row level security;
