# 达人建联第 3–5 步：定向计划 / 对话分析 / 重点达人（1223.744）

负责人 2026-12-23：做第 3–5 步；重点达人按近 30 天发样、出单门槛筛（设置内可改，TAB 内单独一个设置子 TAB）；佣金比例走接口；**本次不建定向计划、不给达人发消息**。
最终计划：https://claude.ai/artifact/7MjUCKGNFzQnq2PUHi7Py7

## 只读边界

`outreach-hub` 只放行 5 个 TikTok 查询接口（代码里 `TT_PATHS` 白名单）：定向计划列表、计划详情、联盟订单、会话列表、会话消息。没有建计划、改计划、建会话、发消息的代码。

页面：左侧「群发及定向」`/outreach-plans`（1223.748 起，从达人建联拆出，权限沿用 `outreach`）。

## 口径

| 项 | 规则 | 例 |
|---|---|---|
| 订单行 | 主键 = 订单 + SKU + 内容，只算一次；按商品、按达人两种看法合计相等，不等直接报错不出表 | — |
| 有效订单 | 去掉取消（INELIGIBLE）、全退 | — |
| 预计佣金 | 计佣金额 × 接口佣金率；自然、广告都有只算自然 | 计佣 100、自然 15%、广告 5% 都有 → 算 15 |
| 归属 | 出单当天的归属人，首次入库时定下，之后不变 | 12-01 归甲、12-10 转乙 → 12-05 的单算甲 |
| 两个名字 | 只在订单带定向计划 ID 且计划建立人 ≠ 归属人时写 | 「计划 甲 · 归属 乙」 |
| 计划建立人 | 管理员指定 → 计划名里的姓名 → 简称 → 站点只有一位负责人 → 未登记 | 「llh-热销-…」→ 林丽洪 |
| 聊天发送人 | 达人 → 平台通知 → 插件群发记录（同达人同内容 ≤10 分钟）→ 计划卡片的建立人 → 未识别 | 未识别不计入任何人；查聊天里灰字写「可能是 X」 |
| 回复 / 申样 / 出单 | 第一条消息后 7 天内回复；14 天内申样 / 有效订单 | 最近几天偏低 |
| 重点达人 | 昨天往回 N 天，按站点 + 用户名；发样 = 已寄出的样品订单，出单 = 有效联盟订单 | 默认 发样≥1 且 出单≥10 |

近似：订单当天归属由 `creator_ownership.evidence` 还原；订单状态在第 1 / 3 / 7 / 14 / 35 天重读，其余日子不变；BD 线下寄样不在申样单里，不计。

## 同步

- pg_cron `outreach-hub-sync` 新加坡 08:00–08:58 每 2 分钟一步，一步最多 4 店、60 秒；同店串行 350ms 一次。
- 首次：订单回补 60 天、聊天回看 14 天。聊天没读完的次日接着读（游标在 `outreach_hub_shops.state`）。
- 某店某部分当天失败 3 次 → 放过，次日再来；页面右上角变红，悬停看原因。
- 订单、聊天都留 180 天，每天同步完清一次。
- `outreach-hub-remind` 08:59：提醒开关默认关；发群成功后才标「已提醒」，一张卡最多 60 位。

## 文件

`supabase/migrations/20261223160000_outreach_hub.sql`（表 + 计算函数）· `20261223170000_outreach_hub_cron.sql`（定时）· `supabase/functions/outreach-hub/` · `_shared/outreach-hub.ts` · `src/routes/api/public/hooks/outreach-hub-cron.ts` · `src/lib/outreachHub.ts` · `src/lib/key-creator-card.ts` · `src/components/outreach/{PlansPanel,ChatPanel,KeyCreatorsPanel,HubParts}.tsx`

## 回退

1. SQL Editor：`select cron.unschedule('outreach-hub-sync'); select cron.unschedule('outreach-hub-remind');`
2. `src/lib/tabs.ts` 去掉 `outreach-plans`（群发记录 TAB 放回 `outreach.tsx`）。新表只有本功能在用，留着不影响其他页面。

## 未核验（上线后核）

- 联盟订单、会话消息的真实返回只用只读通道看过部分字段；订单查询是 POST，只读通道调不了，第一次真实调用在部署后。
- 真实耗时：估 PH 每天约 1,300 个会话 ≈ 8 分钟，首次 14 天聊天约需 3–4 天补完。
- 插件群发匹配：`outreach_touches` 目前为空，等插件登录实测后才能核。
- 简称 li / cxt / llh / lx / llx 是按现有计划名推断的，待负责人确认。
