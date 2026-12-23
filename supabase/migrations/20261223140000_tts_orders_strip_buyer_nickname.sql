-- 1223.745 清掉已入库的买家昵称 / 头像（US 订单接口返回，规则是买家个人信息不入库；12-23 查到约 608 单）。
-- 先让 Lovable 部署 tts-export（1223.745）再跑，否则订单更新时会再写回来。订单其他内容、金额不变；这两个字段没有页面或导出在用。
update public.tts_orders set raw = raw - array['buyer_nickname', 'buyer_avatar']
where shop_id = '7496190506723674735' and raw ?| array['buyer_nickname', 'buyer_avatar'];
-- 字段记录里的样例也带昵称 / 头像，只留字段名
update public.tts_sync_state set unknown_fields = unknown_fields
  || case when unknown_fields ? 'orders.新字段.buyer_nickname' then '{"orders.新字段.buyer_nickname": {"sample": "（不入库）"}}'::jsonb else '{}'::jsonb end
  || case when unknown_fields ? 'orders.新字段.buyer_avatar' then '{"orders.新字段.buyer_avatar": {"sample": "（不入库）"}}'::jsonb else '{}'::jsonb end
where unknown_fields ?| array['orders.新字段.buyer_nickname', 'orders.新字段.buyer_avatar'];
select count(*) as 剩余 from public.tts_orders where shop_id = '7496190506723674735' and raw ?| array['buyer_nickname', 'buyer_avatar'];
