-- 评论查看：出单接口开关（1223.743）。旧接口 /analytics/202509/shop_products/{id}/performance 2027-01-31 下线。
-- 默认 old = 与现状相同；切换 / 回退只改这一个值，不用重新部署：
--   update public.review_settings set orders_api = 'new' where id = 1;   -- 切到新接口
--   update public.review_settings set orders_api = 'old' where id = 1;   -- 回退（仅 2027-01-31 前有效）
alter table public.review_settings add column if not exists orders_api text not null default 'old';
alter table public.review_settings drop constraint if exists review_settings_orders_api_check;
alter table public.review_settings add constraint review_settings_orders_api_check check (orders_api in ('old', 'new'));
