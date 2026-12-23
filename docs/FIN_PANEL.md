# TK 财务订单面板（/fin-report）

目标：与外部项目 finance-order 主界面「主汇总」「分月回写表」「全站点汇总」同口径，数据改为接口每日入库，不再手工导出订单表 / 财务表。

## 数据流
1. `tts-daily-sync`（新加坡 06:40 / 06:52）→ `tts_orders`、`tts_finance_tx`
2. `fin-panel-refresh`（07:30–07:49 每分钟）→ `fin_refresh_next()` → `fin_month_facts`（站点 × 订单创建月一行 JSON：件数、金额、各 SKU 件数）。近 3 个月每天重算，更早每 7 天；订单与结算都有 watermark 的店才算
3. 打开页面 → `POST /api/public/hooks/fin-panel` 读 `fin_month_facts` + 现读飞书（默认配置表、广告费、其他费用、商品信息表、SKU匹配表-TK、包装）→ `src/lib/fin-panel/compute.ts` 计算
4. 回写（默认关）：`fin_settings.writeback_enabled` = true 才能写；`fin-writeback-cron` 或管理员手动

## 例：PH 2026-10 财务毛利
财务回款（本币 ÷ PHP 汇率）−（产品 + 包装 + 操作 + 头程 + 代发 + 税筹）RMB ÷ CN 汇率 − 仓储费 − 广告费 × 0.955。
同一份公式文本写进导出 Excel / 飞书 G 列，页面显示的是代入后的数值。

## 与 finance-order 的差异（都是变更）
- 归月、SKU 匹配、公式不变；已有月份 + 国家的行**原位覆盖**，finance-order 是追加并标「组N-本次」
- 覆盖时保留飞书里：AL / AM、BG、该行原汇率 AN、以及本次为空而原来有值的格
- 总表只更新已有行 D:N，没有的行列为「跳过」，不新增
- 未做：发货成本复盘、数据匹配情况两个页签
- 刻意保留的停止条件：有件数的海外仓在表里没有列、站点缺汇率、数据超过 30 小时未重算 → 不写

## 覆盖范围
PH / TH / VN / MY / SG / JP / PH2 / US / MX-AR，2026-08 起。MX-NE、MX-SJ 缺订单接口权限（105005），补授权并开 `daily_sync` 后：`update fin_shops set enabled=true where site in ('MX-NE','MX-SJ');`。PHL 无授权店。

## 核对结果
见 docs/WORKLOG.md 1223.740 起各条。

## 回退
- 页面：从 `src/lib/tabs.ts` 去掉 `fin-report`
- 数据库：migration `20261223040000` 末尾注释有 drop 语句，只涉及 `fin_*`，不动订单 / 结算表
- 回写：`update fin_settings set writeback_enabled=false;`
