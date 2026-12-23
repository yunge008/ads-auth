# TK 财务订单面板（/fin-report）

目标：与外部项目 finance-order 主界面「主汇总」「分月回写表」「全站点汇总」同口径，数据改为接口每日入库，不再手工导出订单表 / 财务表。

## 数据流
1. `tts-daily-sync`（新加坡 06:40 / 06:52）→ `tts_orders`、`tts_finance_tx`
2. `fin-panel-refresh`（07:30–07:49 每分钟）→ `fin_refresh_next()` → `fin_month_facts`（站点 × 订单创建月一行 JSON：件数、金额、各 SKU 件数）。近 3 个月每天重算，更早每 7 天；订单与结算都有 watermark 的店才算
3. 打开页面 → `POST /api/public/hooks/fin-panel` 读 `fin_month_facts` + 现读飞书（默认配置表、广告费、其他费用、商品信息表、SKU匹配表-TK、包装）→ `src/lib/fin-panel/compute.ts` 计算
4. 回写（管理员点「回写飞书」，弹窗列出范围、确认后才写；`fin_settings.writeback_enabled` = true 才能写）：只写页面显示的 月份 × 站点。先 dry 预检再写，两次都由服务端现算
   - 目标 sheet 在 `fin_settings.summary_sheet` / `tk_sheet`。现为测试 sheet「面板回写测试-明细」「面板回写测试-总表」（整表复制自「汇总数据回写」「全站点汇总2026」，格式一致）
   - 切到正式表：`update public.fin_settings set summary_sheet='汇总数据回写', tk_sheet='全站点汇总{yyyy}' where id=1;`，之后提醒负责人删 4 个「面板回写测试-*」sheet
   - 定时回写不启用（负责人 12-23 改为手动，**变更**）：`20261223050000` 不要跑，`fin-writeback-cron` 路由保留未排定时

## 按月「总计」行（1223.750）
当月全部已接入站点之和，排在各站点最前；站点筛选首项「总计」：不选 = 总计 + 全部；只选总计 = 只有总计行；选了站点没选总计 = 不出总计行。总计不随站点筛选变化，不回写飞书。
例：2026-10 总计财务GMV 237,239.92 = 9 站之和；飞书 TK-小计另含 PHL、MX-NE、MX-SJ（未接入），所以更大。

## 例：PH 2026-10 财务毛利
财务回款（本币 ÷ PHP 汇率）−（产品 + 包装 + 操作 + 头程 + 代发 + 税筹）RMB ÷ CN 汇率 − 仓储费 − 广告费 × 0.955。
同一份公式文本写进导出 Excel / 飞书 G 列，页面显示的是代入后的数值。

## 与 finance-order 的差异（都是变更）
- 归月、SKU 匹配、公式不变；已有月份 + 国家的行**原位覆盖**，finance-order 是追加并标「组N-本次」
- 覆盖时保留飞书里：AL / AM、BG、该行原汇率 AN（总表同一行也按这个汇率换算，两表一致）、以及本次为空而原来有值的格
- 总表只更新已有行 D:N，没有的行在弹窗里红字列出，由人先在飞书新增
- 未做：发货成本复盘、数据匹配情况两个页签
- 刻意保留的停止条件：有件数的海外仓在表里没有列、站点缺汇率 → 不写；数据超过 30 小时未重算、当月广告费没登记 → 只提示

## 覆盖范围
PH / TH / VN / MY / SG / JP / PH2 / US / MX-AR，2026-08 起。MX-NE、MX-SJ 缺订单接口权限（105005），补授权并开 `daily_sync` 后：`update fin_shops set enabled=true where site in ('MX-NE','MX-SJ');`。PHL 无授权店。

## 核对结果
见 docs/WORKLOG.md 1223.740 起各条。

## 回退
- 页面：从 `src/lib/tabs.ts` 去掉 `fin-report`
- 数据库：migration `20261223040000` 末尾注释有 drop 语句，只涉及 `fin_*`，不动订单 / 结算表
- 回写：`update fin_settings set writeback_enabled=false;`
