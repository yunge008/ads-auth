# engrave-ask（已作废，2026-12-18）

> **状态：作废，代码保留，Cloudflare 上的 Worker 未删除。** 本说明在 Duet「ads-auth 与 finance-order」频道补记（1218.689），只加说明，本目录代码未改。

## 作废记录

| 项 | 内容 |
|---|---|
| 作废日期 | 2026-12-18 |
| 定时触发 | 已清空。主聊天转述约 2026-12-18 09:04 UTC 被清空，清空操作不是 Duet 这边做的（时间未逐条核验）；12-18 10:40 UTC 只读核对 Cloudflare：`schedules = []` ✅ |
| Cloudflare 标签 | `DEPRECATED-unused-since-2026-12-18`、`safe-to-delete`（Duet 主聊天 12-18 加，已核 ✅） |
| 所在位置 | Cloudflare Worker `engrave-ask`，子域名 `finance-order.workers.dev`；D1 `engrave_ask`（`wrangler.toml` 里的 database_id）未动 |
| 代码 | 保留在本目录，未删、未改 |
| 可删条件 | 负责人定：先保留；Cloudflare 免费额度（cron / Worker / D1）不够用时再删 Worker 和 D1 |
| 相关飞书 | 刻字表格（`FEISHU_SS`）里的「未发货临期预警」sheet 由负责人自己处理；「刻字询问话术」`dQmac`、「刻字询问记录」`dQmad` 不再有程序写入 |

## 原来做什么

- 刻字单自动询问第 1 步（1215.626）：每分钟查 PH 待发货刻字单，判定后写「刻字询问记录」，默认只登记不发（`ALLOW_SEND=0`）
- 未发货临期预警（1217.673 / 1217.674）：新加坡 08:05 / 12:05 写「未发货临期预警」sheet
- 每天新加坡 07:45 调 Lovable `/api/public/hooks/engrave-ask-token` 取令牌（Lovable 侧路由与 `engrave_ask_settings` 表仍在，未清理）

## 注意

- `wrangler.toml` 仍写着 `crons = ["* * * * *"]`：**不要直接 `wrangler deploy`**，否则每分钟定时会恢复。要重新启用先找负责人确认。
- 删除时一并考虑：Cloudflare Worker `engrave-ask`、D1 `engrave_ask`、Worker 密钥、Lovable 路由 `engrave-ask-token`、migration `20261215050000_engrave_ask.sql` 建的设置表（DB 改动只能走新 migration）。
