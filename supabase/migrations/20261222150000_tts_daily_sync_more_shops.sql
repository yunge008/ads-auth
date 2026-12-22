-- 订单 / 财务每日入库扩到其余店铺（负责人 2026-12-22：全店铺拉 9–11 月对账）。
-- 回补起点沿用 tts-export SYNC_FROM = 2026-08-01；开启后由 tts-daily-sync（新加坡 07:00/14:00/20:00 前）自动续跑。
-- 2026-12-22 AI 只读通道实测：下面 7 店 财务结算 + 订单详情 接口均 code 0。
-- 未开：MX-NE（7494206066492605792）、MX-SJ（7494137288213169746）订单接口 105005 缺订单权限，重新授权后再开；PHL 无授权店铺。
update public.tts_shops set daily_sync = true
where shop_id in (
  '8646920450130020342', -- VN
  '7494720669361540086', -- MY
  '8646920450052491254', -- SG
  '7496238521581733988', -- JP
  '8647747183617214371', -- PH2
  '7496190506723674735', -- US
  '7496202524765031009'  -- MX-AR
);
select shop_id, region, shop_name, daily_sync, status from public.tts_shops order by region;
