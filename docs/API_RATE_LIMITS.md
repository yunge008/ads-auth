# 外部 API 限速 · 定时任务 · Lovable 数据库用量指引

> 用途：全项目对 TikTok Shop API、TikTok Business（BC/Ads）API、飞书开放平台的调用需求，现有定时任务的时间段与调用量，以及 Lovable Cloud 数据库的活跃时长与积分，都放在一处。**新增/修改外部调用、新增定时任务、新增会读写数据库的后台功能前必读 §0。**
> 核对脚本：`bash tools/check-api-limits.sh`。代码里出现、本文「登记表」没有的接口路径会被列出并返回非 0；把新路径补进对应表格（含频率、峰值估算）后再提交。
> 标记：✅ 已核验 ｜ ⚠️ 未核验/估算 ｜ 🔴 已知超速风险

最后更新：2026-12-27（1227.815：`attribution-snapshot-retry` 07:50；之前 1223.740：`fin-panel-refresh` 07:30–07:49、`fin-writeback-*` 未启用；之前 1217.674：`engrave-ask` 刻字询问查单改按 ON_HOLD / AWAITING_SHIPMENT 分开查、每页 100 翻到底（每状态 ≤5 页），临期预警改每分钟 1 家店（7 店约 08:05–08:11 / 12:05–12:11）；之前 1217.673：Worker `engrave-ask` 加未发货临期预警，新加坡 08:05 / 12:05 各 1 轮，不经 Lovable；之前 1215.626：Cloudflare Worker `engrave-ask` 刻字单自动询问，PH 每分钟查单；之前 1214.615：新增 §0 规则速查、§1.3 飞书限额、§4 改为 12-14 实测时间线（新加坡时间）、§10 Lovable 数据库用量与积分）

---

## 0. 规则速查（新功能必读，负责人 2026-12-14 要求）

**优先级（负责人 2026-12-13 定）：Lovable 数据库活跃时长 > TikTok（Shop / BC）限速 > 飞书限速。** 三者冲突时按这个顺序让步；任务尽量集中、重任务留冗余。

| # | 规则 | 例子 |
|---|---|---|
| A1 | **定时任务先塞进已唤醒窗口**（§10.3），挨着已有任务排，不单独开新时段 | 新的每日 BC 汇总任务 → 排在 03:10–04:00（GMV 取数窗口）或 06:00–07:00（达人出单窗口）里，不要排 14:00 |
| A2 | 业务上必须单独时段的，先算账写进方案，给负责人拍板 | 单独时段每次至少按「运行时长 + 5 分钟空闲」计费：每天 1 次 1 分钟 ≈ 0.23 积分/月；新加坡 08–21 每小时 1 次 ≈ 3.3 积分/月；全天每 5 分钟 ≈ 56 积分/月（库永不休眠） |
| A3 | **不要用高频 pg_cron 轮询当闸门**（`where exists` 空跑也算唤醒，⚠️ 推断未核验）；窗口内的续跑可以每分钟/每 5 分钟，窗口外不留轮询 | `creator-orders-step` 的 `*/5` 只跨 06:00–08:55，不是全天 |
| A4 | 不需要数据库的外部任务（飞书 → 飞书、纯计算）放 GitHub Actions / Cloudflare Worker，不经 Lovable | 1213.610 飞书 U 列迁出（每小时 1 次，迁完约省 3 积分/月） |
| A5 | 页面不加后台自动轮询接口（每次请求都会唤醒或续命数据库）；要「实时」就做手动刷新按钮 + 浏览器缓存 | 现有页面的 `setInterval` 只刷新本地计时显示，不请求后端，符合 |
| A6 | 同一窗口内**分散 API 调用**：同一 BC 接口、同一店铺同类 Shop 接口不并行；按 §7.2 分钟槽错开，时间写新加坡时间 | GMV 取数占 :15–:29/:45–:59，达人出单占 :00–:14/:30–:44 |
| A7 | 同一窗口内重数据库任务（单次 > 60 秒或大批写）**不并行**，错开 ≥5 分钟；看 `cron_req_log` 的 elapsed_ms 与 pg_net 超时判断是否挤 | 12-14 06:20–06:30 达人出单 3 次 pg_net 60 秒超时，同窗口已有 06:40 订单入库 293 秒、07:00 归因快照 264 秒，再加重任务应放 07:10 之后 |
| A8 | 新落库先估体量：库已 3.28GB / 上限 7.6GB，近 18 天日增约 57MB（§10.4）；能存汇总不存明细 | — |
| A9 | 改完同步本文 §3 登记表、§4 时间线、§10.3 窗口，跑 `bash tools/check-api-limits.sh` | — |

---

## 1. 官方限额

### 1.1 TikTok Shop Open API（Partner Center「Rate limits」文档，✅ 2026-11-27 全文读过）

- **按 App × Shop 动态限额**，平台按负载调整，不公布固定值；不同接口、不同操作类型单独计数。
- 文档给的参考量级：重写入 / Analytics 类 **0.2–1 次/秒**；普通写 1–3；普通读/同步 3–10；轻量读/批量 5–20。批量接口一次调用只算 1 次。
- 被限流信号：HTTP **429** 或业务码 **36009002**；应读 `Retry-After`，指数退避加抖动（文档示例：基数 1s、上限 60s、最多 5 次）。503 是服务端问题，不是限流。
- 店铺停用：401 + 36009043 / 36009044（不是限流，重试无用）。沙箱 1000 次/小时（36009037）。

### 1.2 TikTok Business API（✅ 2026-11-27 负责人贴来官方「Rate limits v1.3」全文）

- **按开发者应用 × 接口计数**：所有广告户、所有授权连接共用一个桶；不同接口互相独立（`/campaign/get/` 打满不影响 `/ad/get/`）。
- 三种限额同时生效：QPS / QPM / QPD。超限返回 **40100**。**超 QPM → 停 5 分钟；超 QPD → 停到次日 UTC 0 点（新加坡 08:00）**；QPS 超限的停顿时间文档没写。
- 应用等级（默认 Basic，只能逐级申请：My Apps → App Detail → Authorization）：

| 等级 | 一般接口 QPS / QPM / QPD | `/gmv_max/report/get/` QPS / QPM / QPD |
|---|---|---|
| **Basic（默认）** | 10 / 600 / 864,000 | **8 / 240 / 80,000** |
| Advanced | 20 / 1,200 / 1,728,000 | 12 / 360 / 120,000 |
| Premium | 30 / 1,800 / 2,592,000 | 20 / 600 / 200,000 |
| Ultimate | 50 / 3,000 / 4,320,000 | 20 / 600 / 200,000 |

- 其他单列接口（本项目用到的）：无。`/campaign/gmv_max/*`、`/gmv_max/campaign/get/`、`/tt_video/authorize/` 等按一般接口算。
- 官方建议：批量请求；客户端令牌桶或消息队列控制并发。
- ⚠️ 本应用实际等级未确认：没申请过即为 Basic（以下按 Basic 核对）。


### 1.3 飞书开放平台（✅ 2026-12-14 读官方「频控策略」及各接口文档）

- **按 每个 API × 每个应用 × 每个租户** 计数；不同接口互相独立。超限返回 HTTP 429（部分旧版接口 HTTP 400）+ `code 99991400`，响应头 `x-ogw-ratelimit-reset` = 建议等待秒数。
- 本项目用到的接口：

| 接口 | 限额 | 本项目峰值（估） |
|---|---|---|
| 读取单个范围 `sheets/v2/.../values/{range}`、读取多个范围 | 100 次/秒 | 读表按人拆并发 3、8 张建联表并发读 → ≤约 10 次/秒 ⚠️ |
| 向单个/多个范围写入 `values_batch_update`、追加 `values_append`、增加/插入行列 `dimension_range`、下拉 `dataValidation` | 100 次/秒 | 几次/秒 |
| 获取工作表 `sheets/v3/.../sheets/query` | 1000 次/分钟 & 50 次/秒 | 每张表 1 次 |
| 获取知识空间节点 `wiki/v2/spaces/get_node` | **100 次/分钟** | 每次读表前 ≤1 次 |
| 自定义机器人（群 webhook） | 单机器人 **100 次/分钟、5 次/秒**；官方建议**避开整点、半点**（易报 11232） | 每任务 1–数条 |

- 体量限制：读取单次返回 ≤10MB；写入单次 ≤5,000 行 × 100 列、单元格 ≤50,000 字符。
- 现状：`_shared/feishu.ts` 读表遇 99991400 / not ready 类按 1/2/4/8 秒退避重试，**不读 `x-ogw-ratelimit-reset`**；写表（`writeValues` / `appendValues`）**不重试**，失败直接报错。
- ⚠️ 机器人通知时间：0102.897 起各任务不再自己发，只有 08:00 日报 1 条；目前未见 11232 报错，如出现，把发送挪到 :03/:33 这类时刻。

---

## 2. 现有客户端的限速/重试实现

| 客户端 | 位置 | 间隔 | 限流判定 | 退避 | 读 Retry-After |
|---|---|---|---|---|---|
| `ttGet` / `ttPost`（BC） | `supabase/functions/_shared/tiktok.ts`（Node 路由也引用） | 成功后等 150ms；**无跨请求/跨进程全局限速** | 40100、50002、消息含 Too many requests / frequent | 3s·2ⁿ，共 5 次（总等约 45s） | 否 |
| `authOne`（BC 素材授权） | `authorize-batch/index.ts` | 无；8 个广告户并发 | 消息含 too many requests / rate limit、429 | 1s·2ⁿ+抖动，共 5 次 | 否 |
| `ttsCall`（Shop） | `supabase/functions/_shared/tts.ts` | 同一 isolate 内 ≥350ms（≈2.8 QPS） | 429、36009002；5xx 也重试 | min(8s, 1s·2ⁿ)+0–400ms，共 5 次 | 否 |
| `ttsGet`（Shop，Node） | `src/lib/creator-orders.server.ts` | **无间隔** | 429、36009002；5xx、网络错也重试 | 1/2/4s，共 4 次 | 否 |

**结论**：BC 报表 240 QPM 超限罚停 5 分钟，现有退避最多等约 45 秒 → 一旦触发，本轮剩余请求全部失败。是否「静默」取决于调用方怎么记错（见 §4）。

---

## 3. 登记表（脚本读取第一列反引号里的路径；新路径必须登记）

### 3.1 TikTok Business（BC）——全部共用一个应用桶

| 路径 | 调用方 | 触发 | 每次调用量（估） | 峰值 |
|---|---|---|---|---|
| `/gmv_max/report/get/` | 达人出单 `creator-orders` | 新加坡 06:00 每日一轮，最晚 08:55 续跑；1215.625 起 12:02、17:02 各加一轮只刷今天（约 +220 次/天）；页面可手动刷新 | 前天、昨天、今天各取当日启用户，每户最多 3 个户×天单元 | 串行分步，完成即停 |
| `/gmv_max/report/get/` | 素材成效 / 对账 `gmv-max-material` | 手动 | 每户×每天数次～数十次 | 串行 ≤约 180 QPM ⚠️ |
| `/gmv_max/report/get/`、`/gmv_max/campaign/get/` | GMV MAX 接口取数（归因阶段 B）`gmv-api-daily` | pg_cron `gmv-api-daily` 新加坡 03:15–03:59 每分钟 + `gmv-api-daily-overflow` 06:15–07:59 的 :15–:29/:45–:59 每分钟（1213.609）检查一次（有租约或已完成收尾则不发请求，每次只起 1 步 ≤30 次调用） | 每个有启用户的站点（现 10 个）× 本月至今（1206.588 起：1 号不抓；5 号另加上月重抓一次，原 1–3 号）：每户 campaign 合计 1 + campaign 列表 1–2 + 每天消耗 1 + 每个有数据的 campaign 约 2 次；⚠️ 估每天约 600–900 次（每月 5 号翻倍），未实测 | 串行，单步 ≤30 次、≤45 秒 → ≤约 40 QPM |
| `/gmv_max/report/get/` | GMV MAX 监控 | 自动任务停用 | 保留手动抓取 | 无定时调用 |
| `/gmv_max/report/get/` | 建组页近 N 天消耗 `gmv-max-write`、`gmv-max-live-status`、`gmv-max-raw-export`（经 `_shared/gmv-max-report.ts`；0102.874 起另有紫鸟电脑脚本 `tools/gmvmax-export` 手动按月逐户串行调用）、`gmv-max-sync`（已暂停） | 手动 | 每次几～几十次 | 串行 |
| `/gmv_max/campaign/get/` | 同上各处 + 达人出单 | 同上 | 每户每天 1～数页 | 低 |
| `/gmv_max/video/get/` | `gmv-max-material` | 手动 | 少量 | 低 |
| `/gmv_max/store/list/` | `gmv-max-write`、`gmv-max-campaign-info` | 手动 | 1 | 低 |
| `/gmv_max/identity/get/` | `gmv-max-write`、`gmv-max-identity-get` | 手动 | 1/户 | 低 |
| `/gmv_max/exclusive_authorization/create/` | `gmv-max-write`（按钮已下线） | — | 0 | — |
| `/campaign/gmv_max/create/` | `gmv-max-write`、`_shared/gmv-max-adgroup.ts` | 建组手动 | Excel 一批 = 行数 | 串行 |
| `/campaign/gmv_max/info/` | `gmv-max-write`、`gmv-max-campaign-info` | 建组手动 | 每组 1～2 | 串行 |
| `/campaign/gmv_max/update/` | `gmv-max-write` | 建组手动 | 每组 1～若干（BUSY 退避 5/10/20s） | 串行 |
| `/store/product/get/` | `gmv-max-write`（商品预检） | 建组手动 | 每店数页 | 低 |
| `/identity/get/` | `gmv-max-write` | 手动 | 1/户 | 低 |
| `/bc/get/` | `gmv-max-write`、`tiktok-oauth-exchange` | 授权回调 | 1 | 低 |
| `/oauth2/access_token/` | `tiktok-oauth-exchange` | 授权回调 | 1 | 低 |
| `/advertiser/info/` | `balance-alert`、`bc-list-advertisers`、`gmv-max-sync` | 每日新加坡 07:38 + 设置页打开 | 每 100 户 1 次 | 低 |
| `/advertiser/balance/get/` | `balance-alert` | 每日 07:38 | 每户/每 BC 1 次 | 低 |
| `/report/integrated/get/` | `balance-alert` | 每日 07:38 | 每户 1 次 | 低 |
| `/tt_video/authorize/` | `authorize-batch` | 每日新加坡 07:32 自动 + 首页手动 | 每条素材 1 次 | 🔴 首页 3 路×每路 8 户并发 = 最多 24 并发，可能超 10 QPS（失败会显示在结果行，不静默） |
| `/adgroup/get/` | `tiktok-comments-sync` | 手动（评论内容 tab 已隐藏） | 少量 | 低 |
| `/comment/list/` | `tiktok-comments-sync` | 同上 | 少量 | 低 |

### 3.2 TikTok Shop——按 App × Shop 计数（各店独立）

| 路径 | 调用方 | 触发 | 每次调用量（估） | 峰值（单店） |
|---|---|---|---|---|
| `/analytics/202509/shop_products/{x}/performance` | 评论查看 `reviews`（⛔ TikTok 2027-01-31 下线；12-23 起已随机返回 410 / 36009034，同步 13 个商品被拒；新接口模式下只用来取星级） | 每晚新加坡 04:10/04:20/04:30（1227.817 由 00:35/01:35/02:35 改）+ 手动「同步」 | 每商品 1 次（+180 天回补分段）；✅ 2026-11-27 实测 PH 734 次、TH 635 次无报错 | ≈2.8 次/秒（高于 Analytics 参考 0.2–1）⚠️ 目前未触发限流 |
| `/analytics/202611/shop_products/metric_performance_details` | 评论查看 `reviews`（1223.743，`review_settings.orders_api=new` 时取逐日出单，默认关） | 同上 | 每店 商品数 ÷ 100 次（8 天窗口；商品数 × 天数 ≤ 800，实测 100×8、20×60 可用，200×8 时好时坏、50×60 报 36009003）；全部店约 20 次/晚；首次回补 180 天每商品 3 次 | 1 次约 2–6 秒，串行 |
| `/analytics/202605/shop_products/performance` | `reviews` | 同上 | 每店数页 | 低 |
| `/analytics/202605/shop_videos/performance` | 达人出单补名、`gmv-max-material` | 清晨取数后按需续跑 | 每站点 ≤5 页 | **无间隔**，单店 ≤约 1–2 次/秒 ⚠️ |
| `/analytics/202609/shop_videos/batch_performance` | 达人出单补名 + 页面封面/视频（`media`，打开/翻页时每站点每 100 个 VID 1 次，封面 6 小时过期、页面缓存 5 小时，1209.595）、`gmv-max-material`、`gmv-api-daily`（补 handle / 发布时间，每次 100 个 VID、间隔 1 秒）、`video-post` 排程成效（1224.765：打开页面时每站点每 60 天 1 次、最多 3 次、间隔 1 秒，页面缓存 10 分钟，无定时） | 同上；`gmv-api-daily` 新加坡 03:15–05:58，租约内或收尾后跳过 | 每 100 个 VID 1 次；`gmv-api-daily` 只查 co_vid 里缺 handle 且 20 小时内没查过的 VID（首日约每站点几十次，之后只有新 VID） | 同上 ⚠️ |
| `/analytics/202409/shop_videos/performance` | `gmv-max-material` | 手动 | 少量 | 低；⛔ 2027-01-31 下线（只有手动探测在用，日常任务已用 202605 / 202609）|
| `/analytics/202509/shop_videos/{x}/performance` | `gmv-max-material` | 手动 | 每 VID 1 次 | 2.8/s 上限（ttsCall 不适用，Node 版）；⛔ 2027-01-31 下线（只有手动探测在用，日常任务已用 202605 / 202609）|
| `/customer_service/202309/conversations` | `tts-p0-probe` cs_probe（客服只读实测）；Worker `engrave-ask` 用 POST（Create Conversation，按 buyer_user_id 取/重开对话，1215.626） | 手动；`engrave-ask` 每张待查刻字单 1 次 | 每分钟 ≤6 单（MAX_CONV）；PH 试点组估 ≤200 单/天 | 低；客服查询每店每天 1 万次（45101004） |
| `/customer_service/202309/conversations/{x}/messages` | `tts-p0-probe` cs_probe；Worker `engrave-ask` 读下单前 3 天至今客户消息 | 手动；`engrave-ask` 每单 1–3 页×10 | 每店 ≤10 次；`engrave-ask` ≤18 次/分钟 | 低 |
| `/customer_service/202606/conversations/{x}/messages` | Worker `engrave-ask` 发一句刻字询问（POST Send Message；**默认不发**：话术表 B1=发送 且 Worker 变量 ALLOW_SEND=1 才发） | 每单最多 1 次 | ≤6 次/分钟 | 低 |
| `/customer_service/202309/agents/settings` | `tts-p0-probe` cs_probe（路径未核验） | 手动 | 每店 1 次 | 低 |
| `/customer_service/202602/sessions/search` | `tts-p0-probe` ai_get（POST 查询，1206.584） | 手动 | 每次排查 ≤约 10 页×100 | 低 |
| `/customer_service/202407/performance` | `tts-p0-probe` cs_probe（路径未核验） | 手动 | 每店 1 次 | 低 |
| （任意 raw 白名单 GET） | `tts-p0-probe` ai_get（1206.581，AI 只读排查） | 手动，AI 会话里逐条调用 | 每次排查 ≤约 20 次 | 低；走 ttsCall 限速+退避 |
| `/order/202309/orders/search` | `tts-export`（每日入库）、`sea-inventory`、`tts-p0-probe`、刻字跟进 `engrave-followup`（1205.558）、Cloudflare Worker `engrave-ask`（1215.626，不经 Lovable；1217.674 刻字询问每分钟按 ON_HOLD、AWAITING_SHIPMENT 各查 1 次 update_time ≥ 近 10 分钟，每页 100、翻到底，每状态 ≤5 页、超出记错误；1217.673 未发货临期预警早晨轮 AWAITING_SHIPMENT 按下单时间升序，剩余都 ≥ X+24 小时即停，1217.674 起每分钟只处理 1 家店） | `engrave-ask` PH 每分钟 1 次（update_time ≥ 近 10 分钟，≤3 页×50）；新加坡 08:05 临期预警每店 ≤10 页×100（通常 1–3 页）；`tts-daily-sync` 每天 1 次，新加坡 07:00 前完成（回补期间 08:04/08:16 临时加 2 轮 `tts-sync-backfill`）（PH、TH；1222.737 起加 VN/MY/SG/JP/PH2/US/MX-AR，回补 2026-08 起约数日，之后每店每轮几次调用）；SEA 库存每日 1 次（09:10）；刻字跟进新加坡 08:00/12:00/17:00（1215.624 起；PH、PH2、TH、VN、MY、SG、JP，只查 ON_HOLD + AWAITING_SHIPMENT、近 14 天） | 每页 100 单；刻字跟进每店每轮约 2–5 次（估：待发货积压 ≤ 数百单） | ≈2.8/s（刻字跟进自带 ≥350ms 间隔、店铺串行） |
| `/order/202309/orders` | `tts-export`（含 1222.735 寄样跟踪补样品订单寄出 / 签收时间：申样预拉窗口 07:10–07:58，每批 50 单、间隔 500ms，先用库里 tts_orders，首次约 4,000 单 ≈ 80 次，之后每天只查在途单）、刻字跟进 `engrave-followup`、Worker `engrave-ask` 临期预警中午轮（1217.673，复查早晨那批） | 同上（刻字跟进：已登记单离开待发货后查最终状态）；`engrave-ask` 新加坡 12:05 1 次/50 单 | 每 50 单 1 次 | ≈2.8/s |
| `/finance/202309/statements` | `tts-export` | 同上 | 每店每天数页 | ≈2.8/s |
| `/finance/202501/statements/{x}/statement_transactions` | `tts-export`、`tts-p0-probe` | 同上 | 每结算单数页 | ≈2.8/s |
| `/return_refund/202602/returns/search` | `tts-export` | 同上 | 每店数页 | ≈2.8/s |
| `/affiliate_seller/202410/orders/search` | `tts-export`、`tts-p0-probe`、`outreach-hub`（1223.744，只读） | 手动导出；每日 08:00–08:58 `outreach-hub-sync`（昨天 + 第 3/7/14/35 天重读，首次 60 天） | 每页 100；同店 350ms 一次 | ≈2.8/s |
| `/affiliate_seller/202508/sample_applications/search` | `tts-export`、`tts-p0-probe` | 手动；每日 07:10–07:58 `sample-cache-prefetch`（全量，1218.679；读完待审后按 `application_ids` 回查消失的待审单 1218.685、按 `update_time_ge` 增量读全部状态做寄样跟踪 1218.687，首次回看 60 天）；每日 08:40 `sample-digest`（优先读当天缓存，缺的店才 lite 翻 PENDING 页，1216.634） | 每页；申样审核另按达人各查 1 次（`creator_user_oepn_id`，取最近 50 条，串行间隔 120ms，1216.632） | 低 ⚠️ 限额未核验 |
| `/affiliate_seller/202507/sample_applications/{x}/review` | `outreach-sample-review`（申样审核「批样通过」，1215.629，只允许 APPROVE） | 手动（点「通过」/ 批量） | 每张申样单 1 次，串行，每次请求 ≤50 条 | 低 ⚠️ 限额未核验；写接口超时不重试 |
| `/affiliate_seller/202608/marketplace_creators/{x}` | `tts-export`；达人出单页头像（`media`，1209.595） | 手动；每日 07:10–07:58 `sample-cache-prefetch`（申样审核预拉，每待审达人 1 次，1218.679）；达人出单 = 打开 / 翻页时 | 每达人 1 次；头像缓存 `co_avatar` 约 48 小时，并发 4、单次 ≤15 秒；申样审核串行 + 每次间隔 120ms（1215.629，MX 109 位达人连续请求报 429 / 36009037） | ≈2.8/s ⚠️ 未实测并发 |
| `/promotion/202309/activities/{x}` | `tts-export` | 手动 | 每活动 1 次 | 低 |
| `/product/202502/products/search` | `tts-export`、`reviews`、`sea-inventory`、`tts-listing`、`sku-catalog-sync`（1215.621，每晚 23:00 11 店各列全部商品，约 30–40 页） | 手动/定时 | 每页 | ≈2.8/s |
| `/product/202309/products/{x}` | `sku-catalog-sync`（1215.621，每晚只取「新增」商品的变体，≤60 个）、`tts-export`（店铺数据导出「商品信息」手动，1203.516 起最多 6 店并行、同店仍串行）、`reviews`、`tts-listing`、`gmv-max-monitor`（listing 名 + 第一个 SKU，每商品每 7 天 1 次，间隔 350ms）、`creator-orders` action `media`（达人出单 SKU 表 PID 主图，仅页面显示到的 PID，缓存 `co_pid_img` 30 天，同站点串行间隔 350ms，1214.614；全量约 2,300 个 PID 只查一次，之后每天约 80 次） | 手动/定时（reviews 补名称） | 每商品 1 次 | ≈2.8/s |
| `/product/202309/inventory/search` | `sea-inventory`（定时已停）；「链接库存」搜索 `sku-stock`（1227.829，服务端路由，只读） | 手动搜索 | 有命中的店各 1 次（每 600 个 SKU 1 次），各店并行、同店串行 | 低 |
| `/product/202309/products/{x}/inventory/update` | `sea-inventory`（开关关闭） | — | 0 | — |
| `/logistics/202309/warehouses` | `tts-export`、`sea-inventory`、`tts-listing`、`sku-stock`（1227.829，实例内缓存 6 小时） | 少量 | 1/店 | 低 |
| `/product/202309/products` | `tts-listing` | 上架手动 | 每商品 1 次（写） | 写类参考 1–3/s，ttsCall 2.8/s ⚠️ |
| `/product/202309/images/upload` | `tts-listing` | 上架手动 | 每图 1 次（写） | 同上 ⚠️ |
| `/product/202309/categories/{x}/attributes` | `tts-listing` | 手动 | 少量 | 低 |
| `/product/202309/categories/{x}/rules` | `tts-listing` | 手动 | 少量 | 低 |
| `/product/202507/products/{x}/replicated_products` | `tts-listing` | 手动 | 少量 | 低 |
| `/authorization/202309/shops` | `tts-p0-probe`（授权/刷新） | 每日 `tts-token-refresh` | 1/店 | 低 |
| `/affiliate_seller/202412/conversation/{x}/messages` | `tts-p0-probe`（建联探测/私信）；`outreach-hub`（1223.744，只读） | 手动；每日 08:00–08:58，每个有新消息的会话 1–3 页（PH 约 1,300 会话/天） | 同店 350ms 一次 | ≈2.8/s |
| `/affiliate_seller/202412/conversations` | 同上；`outreach-hub`（1223.744，只读） | 手动；每日 08:00–08:58，每页 25 | 同店 350ms 一次 | ≈2.8/s |
| `/affiliate_seller/202412/conversations/{x}/messages` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202412/conversations/messages/list/newest` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202508/conversations` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202508/target_collaborations` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202508/target_collaborations/{x}` | 同上；`outreach-hub`（1223.744，只读） | 手动；每日 08:00–08:58，只读新建 / 改过的计划 | 同店 350ms 一次 | ≈2.8/s |
| `/affiliate_seller/202508/target_collaborations/search` | 同上；`outreach-hub`（1223.744，只读） | 手动；每日 08:00–08:58，进行中 + 刚结束的计划 | 同店 350ms 一次 | ≈2.8/s |
| `/affiliate_seller/202509/target_collaboration/{x}/link` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202605/target_collaborations/conflicts/check` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202607/creator_outreach/quota` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202608/conversations/group_counts` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202608/creator_outreach/records/query` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202608/marketplace_creators/search` | 同上 | 手动（文档：约 1 次/秒） | 少量 | 低 |
| `/affiliate_seller/202608/marketplace_creators/search/filter` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202608/target_collaborations/creator_promotion_details/query` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_seller/202610/creator_outreach/eligibility/check` | 同上 | 手动 | 少量 | 低 |
| `/affiliate_creator/202405/showcases/products` | 视频发布 `src/lib/video-post.server.ts`（1223.741，达人令牌，按账号） | 打开选商品时读全部橱窗（串行，浏览器留 10 分钟） | 商品数 ÷ 20 次 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202509/shop_products` | 同上 | 打开选商品时读全部店铺商品（串行，浏览器留 10 分钟）；授权 / 刷新账号时认站点 1 次 | 商品数 ÷ 100 次（PH 545 个 = 6 次；接口若只收 20 则 28 次） | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202602/music/search` | 同上 | 打开选音乐 / 点风格 / 搜索 | 每次 1 页 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202508/profiles` | 同上 | 授权完成 / 手动刷新账号 | 1 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202511/photos/photo_files` | 同上 | 新建时上传封面（写） | 每条 1 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202505/videos/video_files` | 同上 | 新建时上传 ≤10MB 视频（写） | 每条 1 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202511/videos/precheck_task` | 同上 | 建任务时预审（写） | 每条 1 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202601/videos/precheck_tasks/{x}` | 同上 | 查预审：页面跟踪 + `video-post-cron` | 每条约 1–数次 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202607/videos` | 同上 | 发布（写，**不自动重试**，避免重复发） | 每条 1 | 低 ⚠️ 限额未核验 |
| `/affiliate_creator/202509/videos/{x}/status` | 同上 | 查发布结果：页面跟踪 + `video-post-cron` | 每条约 1–数次 | 低 ⚠️ 限额未核验 |

### 3.3 其他外部服务（不受 TikTok 限额约束，列出供排查）

| 服务 | 调用方 | 触发 | 备注 |
|---|---|---|---|
| 飞书开放平台 `open.feishu.cn` | `feishu-read*`、`feishu-writeback`、`attribution-feishu`、`xinpin-tuiguang-calc`、各 cron 机器人通知 | 每晚 23:00 同步、07:32 授权回写、手动；`xinpin-u-10min` 新加坡 08:00–21:00 每小时（每次约 57 次读 + 8 次 D 列复核 + 约 15 次写，8 张建联表并发读） | 读表按人拆请求并发 3；单函数 150s 墙钟 |
| 千易 `open.qianyierp.com`、顶妙 `gogo.topwms.com` | `sea-inventory` | 每日 2 次 | 未见限额文档 |
| Shopee 开放平台 `partner.shopeemobile.com`（0102.877，`docs/SHOPEE_API.md`） | `src/lib/shopee.server.ts`（`hooks/shopee`、`hooks/shopee-cron`） | 每天 04:42 / 04:52；授权时 | 每店每天 3 次（令牌、店铺信息、广告费 1 段）；授权时每店约 15 次（广告费 7 段 + 样例 7 个）；逐店串行，限流退避重试 2 次；每周一另查没启用的店（0102.896，每店约 4 次 + 每 100 单 3 次，上限 20 页）；⚠️ 官方没公布具体数字，未实测 |
| Shopee 开放平台·订单结算（0102.886） | `src/lib/shopee-sync.server.ts`（`hooks/shopee-sync-cron`、设置页「继续读取」） | 每天 04:44–04:58；历史 10:00–17:59 读完为止 | 同时只跑 1 个任务；每 100 单 5 次调用（列表 1、明细 2、结算 2）；2026 年 PH + TH 约 14 万单 ≈ 7,000 次（估算）；限流退避 2 次，仍失败歇 2 分钟 |
| ECO 后台 | `src/routes/api/public/hooks/eco.ts` | 余额预警每日 07:38 | — |
| 网店公开商品清单 `artphro.com/products.json` | `src/routes/api/public/hooks/review-judgeme.ts`（1225.792） | 打开「导出 Judge.me」TAB、导出时，每次 1 页（250 个商品以内） | 无需口令，只含已发布商品 |
| Cloudflare Worker `kol-relay`（`cloudflare/kol-relay`，1214.618） | 插件白天取标签快照 / 改群发标签、上传群发结果（/touch，1214.619）只连它；它每天 07:40 调 `creator-tags` relay_sync + 每站点 snapshot | Cron UTC `10,40 0,23 * * *`：新加坡 07:40，失败才在 08:10、08:40 重试（07:10 空转，当天成功过不碰数据库）（落在 06:00–09:00 已唤醒窗口，避开 07:00 快照与 5 号 07:20 上月重算）；约 1 + 站点数（≈12）次函数调用，每次 < 1 秒 | 免费额度：KV 每天写 ≈14 次（上限 1,000）、D1 写 = 标签改动条数（上限 10 万）；插件登录直连 `creator-tags` plugin_login（每台电脑登录一次唤醒一次） |
| Cloudflare Worker `engrave-ask`（`cloudflare/engrave-ask`，1215.626） | 刻字单自动询问第 1 步：每分钟查 PH 近 10 分钟有更新的待发货单 → 刻字判定 → 查买家对话 → 写飞书「刻字询问记录」；只登记不发（见上表 202606） | Cron `* * * * *`（账户免费 5 个 cron 已用满）；UTC 23:45 = 新加坡 07:45 那一分钟调 Lovable `engrave-ask-token` 取令牌（**唯一一次碰 Lovable 数据库**，落在 06:00–09:00 已唤醒窗口）；令牌出错时最多每小时重拉 1 次 | 免费额度：D1 写约 1.5 万次/天（上限 10 万）；每次运行子请求 ≤约 30；飞书读话术表 10 分钟 1 次、追加记录每分钟 ≤1 次 |
| Seller Center 评价页内部接口（非 Open API，走店铺登录态） | `tools/review-crawler`（负责人 Windows 电脑 + 紫鸟，非服务器） | 建议每天新加坡 03:20（Windows 任务计划，负责人设置）；每店近 14 天约 1–5 页，页间 0.8 秒 | 不占 Open API 桶；限额未知 ⚠️；失败发飞书（config.feishu_webhook）、不完整不入库 |

---

## 4. 定时任务时间线（新加坡时间；✅ 2026-12-14 按库内 `cron_req_log` 实际触发记录核对）

> 时间一律新加坡时间（= 北京时间，UTC+8），cron 里写对应 UTC（减 8 小时）。「用时」= 服务端返回的 elapsed_ms（12-14 一次实测）。`where exists` 不成立、没发请求的轮次不进 `cron_req_log`，所以「触发」只列真正发出请求的。

| 新加坡时间 | 任务（jobname） | cron（UTC） | 12-14 实测 | 外部接口 | 共用桶 |
|---|---|---|---|---|---|
| 03:10 | `tts-token-refresh`（1213.612 由 05:17 改） | `10 19 * * *` | 1 次，2 秒 | Shop 授权 | — |
| 03:15–03:59 每分钟 | `gmv-api-daily`（1213.609） | `15-59 19 * * *` | 43 次（03:15–03:57），每次 7–22 秒；03:57 收尾 | BC 报表 / campaign；Shop `batch_performance` | BC 应用桶；Shop 各店 |
| 04:10 / 04:20 / 04:30 | `reviews-nightly`（1227.817 由 00:35/01:35/02:35 改，接在 GMV API 03:59 收尾后） | `10,20,30 20 * * *` | 12-14 原时段实测 452 秒 / 7 秒 / 8 秒；每次上限 8 分钟 | Shop analytics 商品 | Shop 全部店 |
| 04:42 / 04:52 | `shopee-daily`（0102.877，接在 `reviews-nightly` 后；04:52 只补失败的并发飞书） | `42,52 20 * * *` | ⚠️ 未运行过；每店估约 5 秒，上限 4 分钟 | Shopee 开放平台 | 不占 TikTok 桶 |
| 04:44–04:58 每 2 分钟 | `shopee-sync`（0102.886，Shopee 订单、结算每日增量） | `44-58/2 20 * * *` | ⚠️ 未运行过；每轮上限 45 秒 | Shopee 开放平台 | 不占 TikTok 桶 |
| 10:00–17:59 每分钟（补历史期间） | `shopee-backfill`（0102.886，读完自己注销） | `* 2-9 * * *` | ⚠️ 01-02 13:43 首次挂上只跑了一步，待重挂（20270102210000）；每轮上限 45 秒，估共 3–6 小时 | Shopee 开放平台 | 不占 TikTok 桶 |
| 06:00–08:55 每 5 分钟检查 | `creator-orders-step`（1213.611 每天一轮） | `*/5 0,22-23 * * *` | 06:00–06:55 共 12 次，06:20/06:25/06:30 三次 pg_net 60 秒超时（游标照推进） | BC 报表 / campaign；Shop analytics 补名 | BC 应用桶；Shop 各店 |
| 06:15–07:59 的 :15–:29 / :45–:59 | `gmv-api-daily-overflow`（主窗口没做完才发请求） | `15-29,45-59 22-23 * * *` | 0 次（主窗口已完成） | 同 `gmv-api-daily` | 避开达人出单 :00–:14 / :30–:44 |
| 06:40 / 06:52 | `tts-daily-sync` | `40,52 22 * * *` | 2 次；293 秒 / 61 秒 | 开头先读一次飞书营收利润表配置存库（1226.802，约 3 秒、约 10 次飞书读；1229.845 起 SP 回款、广告费另加 2 次，成功后 06:52 不再读）；Shop 订单 / 财务（PH、TH；1222.737 起 +7 店，店铺串行、两轮分配） | Shop PH、TH、VN、MY、SG、JP、PH2、US、MX-AR |
| 07:00 | `attribution-snapshot-nightly`（job 7，当月） | `0 23 * * *` | 1 次，264 秒；1222.725 起另加未归因达人缓存预算（耗时未实测） | 无外部 | 只占数据库；仍在 06:00–09:00 已唤醒窗口内 |
| 每月 5 号 07:20 | `attribution-snapshot-nightly-2`（上月，1206.588） | `20 23 4 * *` | 非 5 号不跑 | 无外部 | 只占数据库 |
| 07:11–07:29、08:01–08:59 每 2 分钟 | `attr-margin-daily` / `attr-margin-daily-2`（1227.821，归因预估毛利存库） | `11-29/2 23 * * *`、`1-59/2 0 * * *` | 每次最多算 2 个 站点 × 月份；线上 PH 约 100 秒、TH 约 45 秒、其他站 1–25 秒（12-26～27 实测），当月 11 站合计约 5 分钟，算完空返回；07 点档等当天快照出来才算 | 无外部 | 只占数据库；避开 07:30–07:49 财务面板与 07:50 补跑，落在已唤醒窗口。一次性 `attr-margin-init` 补历史月份，补完或满 3 小时自删 |
| 07:50 | `attribution-snapshot-retry`（1227.815，当月补跑） | `50 23 * * *` | 07:00 已成功：只查 1 次表即返回；没成功才重算，约 5–8 分钟 | 无外部 | 只占数据库；落在 06:00–09:00 窗口，不加时长 |
| 每月 5 号 08:20 | GMV 上月重抓收尾（1213.609） | `20 0 5 * *` | 非 5 号不跑 | BC | BC 应用桶 |
| 07:10–07:58 每 2 分钟 | `sample-cache-prefetch`（1218.679，申样审核预拉；今天已读完的店跳过，全部读完后每次只读 2 张小表；1218.687 待审读完的店接着做寄样跟踪增量（每店每天 1 轮，每页 50 条、间隔 120ms，与待审读取共用每步 3 店上限）） | `10-58/2 23 * * *` | 待首跑 | Shop 申样 search + 每待审达人 达人广场 1 次 + 申样历史 1 次（同店串行间隔 120ms，最多 3 店并行） | 各店铺独立；与 06:40 订单入库不同接口，07:00 快照之后 |
| 08:00–21:00 每小时 | `xinpin-u-10min`（1222.730 停用，改 GitHub Actions xinpin-u 写入，不碰 Lovable；12-22 起每 15 分钟 08:05–21:50，每轮约 106 次飞书调用 ≈ 5,900 次/天） | `0 0-13 * * *` | 08:00–11:00 已跑 4 次 | 飞书（每轮约 57 读 + 8 复核 + 15 写） | — |
| 08:05–21:05 每小时 | GitHub Actions `xinpin-u`（Cloudflare Worker 触发，**不经 Lovable 数据库**） | Worker `5 0-13 * * *` | 并行期只比对不写 | 飞书（每轮约 73 次） | — |
| 08:05 / 12:05 起（每分钟 1 家店，7 店约跑到 08:11 / 12:11） | Cloudflare Worker `engrave-ask` 未发货临期预警（1217.673，1217.674 分店；**不经 Lovable 数据库**；那一分钟不跑刻字询问；错开 08:00 / 12:00 `engrave-followup` 同店同接口） | Worker 每分钟触发内判断（变量 LATE_AM / LATE_PM） | 待部署 | Shop 订单 search（早晨，每店 1–10 页）/ 订单详情（中午，每 50 单 1 次）+ 飞书 4–6 次 | Shop 令牌里各店（现只有 PH） |
| 01:04 / 01:16 / 02:04 / 02:16 / 08:04 / 08:16（临时） | `tts-sync-backfill`（1222.738、1223.739，7 店回补期间；回补完撤销） | `4,16 0,17,18 * * *` | 6 次，每次 ≤8.5 分钟 | Shop 订单 / 财务 | Shop 各店（店铺串行） |
| 12-23 全天每 10 分钟（临时，只当天有效） | `tts-sync-backfill`（20261223030000 覆盖上一行；负责人 12-23 批准额外唤醒，约 2 积分额度） | `*/10 1-16 23 12 *` | ✅ 09:40–10:12 共 4 轮全部追平，任务自动删除 | Shop 订单 / 财务 | Shop 各店（店铺串行） |
| 07:30–07:49 每分钟 | `fin-panel-refresh`（1223.740，财务订单面板月事实表，1224.754 起同一次扫描写按日表 `fin_day_facts`；一次性 `fin-day-init` 约 4 分钟后自删；每轮 ≤40 秒，算完即空返回） | `30-49 23 * * *` | 待首跑；本地 3 店 18 个月份共 9.8 秒 | 无外部 | 只占数据库；避开 07:00 归因快照。1228.839 起同一次扫描另写 `prod_day`，本地约 +50%（估线上约 7 → 10～11 分钟，待核）；一次性 `prod-day-init` 补 2026-08 起，做完自删 |
| 07:50–07:59 每分钟，每月 8、9 日 | `fin-prune`（1224.758，财务明细超过 6 个月的月份：锁定月汇总后删明细） | `50-59 23 7,8 * *` | 首次实际删除 2027-03-08；本地 2,179 单 1.7 秒 | 无外部 | 只占数据库；窗口内不加时长 |
| 07:55，每月 10 日 | `sp-prune`（1229.845，SP 订单 / 结算明细只留当月 + 前 6 个月） | `55 23 9 * *` | 首次 2027-01-10；本地删 12.8 万行约 1 秒 | 无外部 | 只占数据库；已唤醒窗口内，与 fin-prune 错开一天 |
| 10:00–13:59 每 2 分钟（临时，拉完自动停；1226.806 起，原 10:00–21:59 每分钟，12-26 连跑 4 小时后数据库约 14:15–21:42 基本无响应；有语句跑超过 60 秒就跳过一轮） | `fin-hist-tick` / `fin-hist-calc`/ `fin-hist-check`（1224.761 试拉；1224.767 补 2025-01～2026-06 × 11 站，check 每 5 分钟、只在有待核对月份时调用，读飞书约 9 次） | `* 2-13 * * *` / `3-59/5 2-13 * * *` | 试拉 1.5 小时；全量估 5–8 小时；同时最多 4 个 `tts-export` 调用，每次约 45 秒 | Shop 订单 / 退货 / 财务 | 店铺优先 PH → TH → VN → MX-AR；报错隔 5 分钟再试、单项最多 150 轮；不发飞书；避开夜间与早晨窗口，期间数据库持续在线 |
| 10:00–21:59 每 10 分钟（临时，追平后自动删，最多 2 天） | `tts-sync-mx-backfill`（1224.762，MX-NE / MX-SJ 回补 2026-08 起） | `*/10 2-13 * * *` | 单轮 ≤8 分钟 | Shop 订单 / 财务 | 只调这两店；避开 06:40 每日入库 |
| 07:52（0102.897 由 08:13 改） | `ad-auth-sheet`（0102.867，需要授权素材写飞书「素材重新授权」） | `52 23 * * *` | 待首跑；≤120 秒 | 飞书读约 2 次 + 写 ≤5 次，不调 TikTok | 飞书；避开 08:20 财务回写 |
| 08:20（周一另 08:24） | `fin-writeback-daily` / `-weekly`（1223.740，**未启用**，20261223050000 负责人审核后才跑） | `20 0 * * *` / `24 0 * * 1` | 测试 sheet 实测 10 组约 1.9 秒 | 飞书读约 8 次 + 写 ≤4 次 | 飞书 |
| 06:00–08:55 每 5 分钟；23:00 / 23:05 / 23:10 | `video-post-morning` / `video-post-night`（1223.741，自有号定时发视频；没有到点任务时约 7 条轻量查询即返回） | `*/5 22,23,0 * * *` / `0,5,10 15 * * *` | 待首跑；单轮上限 200 秒 | Shop 达人接口 `/affiliate_creator/*` | 按账号，与店铺接口不同令牌 |
| 08:00–08:58 每 2 分钟；08:59 | `outreach-hub-sync` / `outreach-hub-remind`（1223.744，定向计划 + 联盟订单 + 达人聊天只读同步；重点达人飞书提醒默认关） | `0-58/2 0 * * *` / `59 0 * * *` | 待首跑；每步 ≤60 秒、最多 4 店；做完后空步只查 1 行 | Shop `/affiliate_seller/*` 查询 | Shop 各店联盟接口（申样预拉 07:58 已结束，错开） |
| 07:32（0102.897 由 08:30 改） | `authorize-daily-1900-bjt`（1213.612 由 19:00 改，名字未改） | `32 23 * * *` | 1 次，40 秒 | BC `/tt_video/authorize/` + 飞书 | BC 应用桶 |
| 07:56（0102.897 由 08:40 改） | `sample-digest`（1216.634，申样快过期推荐批准飞书） | `56 23 * * *` | 1 次，估 10–40 秒（1218.692 起：当天 07:10–07:58 预拉读完的店直接读库 `sample_applications`，不调 TikTok；只有当天没读完的店才现读 11 店 × 每店 1–3 页 `sample_applications/search`，3 店并发、同店串行） | 库读（sample_review_cache + sample_applications 待审 / 近 3 天已通过）+ TikTok Shop 申样 search（仅兜底）+ 飞书机器人 + 飞书表整表覆盖写（1218.691：token、sheets/query、读 1 次、写 1–2 次，达人建联登记表 sheet ZEdQiY） | 各店铺独立 |
| 08:00 / 08:04 / 08:10 | `daily-digest`（0102.897，每日飞书日报；后两次只在没发成功时补发） | `0,4,10 0 * * *` | 待首跑；只读 4 次小表 | 飞书机器人 1 次 | 落在已唤醒窗口，不加时长 |
| 07:38（0102.897 由 08:50 改） | `balance-alert-daily`（1213.612 由 10:00 改） | `38 23 * * *` | 1 次，36 秒 | BC 余额 / 报表 + ECO | BC 应用桶 |
| 08:56 | `mat-month-daily`（0102.878，达人出单月度数据重算当月，1–5 号加算上月） | `56 0 * * *` | 待首跑；本地 1–3 秒 | 无外部接口，只读写库 | 在已唤醒窗口内，不加时长 |
| 全天每分钟 | Cloudflare Worker `engrave-ask`（1215.626，**不经 Lovable 数据库**；07:45 那一分钟先调 `engrave-ask-token` 取令牌，会唤醒数据库，落在早晨窗口） | Worker `* * * * *` | 12-15 部署，待密钥 | Shop 订单查询 PH 1 次/分钟 + 客服对话每单 2–4 次 + 飞书 | Shop PH（与 08:00/12:00/17:00 刻字跟进同店同接口，但每分钟只 1 次查询，不冲突） |
| 10:20 / 10:40 | GitHub `xinpin-u-monitor` / Worker 反向检查（不经数据库） | — | ⚠️ GitHub schedule 12-14 未触发 | 飞书读 9 次 / GitHub 1 次 | — |
| 23:00 | `feishu-sync-nightly` | `0 15 * * *` | 12-13 1 次，330 秒 | 飞书（调用次数未统计 ⚠️）；1215.621 起首步 SKU 主表比对：Shop products/search 约 30–40 次 + 详情 ≤60 次，读源表约 50 次、写比对 sheet 约 17 次 | — |

**已停用（不再唤醒数据库）**：`gmv-max-monitor`（1213.606）、`sea-inventory-day` / `-night`（`engrave-followup` 1213.608 停用，1215.624 恢复为新加坡 08:00/12:00/17:00，需跑 20261215030000）、`attribution-snapshot-nightly-3`、`gmv-max-sync`（`GMV_MAX_SYNC_PAUSED`）。
**非 pg_cron**：评价采集 `tools/review-crawler`（负责人 Windows 任务计划，建议 03:20，写库时会唤醒数据库，⚠️ 实际时间未核验）。

**重叠点**：
- 06:00–07:10 是最挤的窗口：达人出单（BC + Shop analytics）、06:40 订单入库（Shop 订单）、07:00 归因快照（纯数据库）同时段；接口不同桶，但数据库同时有 2–3 个重任务，12-14 达人出单 3 次 pg_net 超时可能与此有关（⚠️ 未定位）。新重任务不要再加进 06:15–07:10。
- 00:35 `reviews`（Shop analytics，约 2.8 次/秒/店）与达人出单补名不再同时段（补名在 06:00 后），原叠加风险已消失。
- 白天手动「达人出单 立即刷新」+ 素材成效对账同时跑时，`/gmv_max/report/get/` 两路串行叠加，仍需注意 240 QPM（R2）。

---

## 5. 静默失败风险清单（会不会「看起来正常但缺数据」）

| # | 场景 | 现在的表现 | 是否静默 | 建议 |
|---|---|---|---|---|
| R1 | BC 报表触发 240 QPM → 等 5 分钟 | `ttGet` 退避约 45s 后报错；达人出单该「户×天」记到 `co_state.last_error`，**连续 2 次失败后跳过该单元**，当小时这户这天不更新 | 🔴 半静默：页面「同步状态」表能看到，但没有飞书提醒；下一天会重新抓（今天和前两天都会重抓，所以 3 天内补齐） | ①每天重抓近 3 天兜底 ②建议：`co_state` 有错误超过 3 小时发飞书 ③手动刷新时页面提示「定时同步正在进行」 |
| R2 | `ttGet` 无全局限速，多路并发 | 每路串行，路数 = 同时在跑的功能数 | ⚠️ | 新增批量 BC 功能必须串行，并登记到本表；如三路叠加常态化，改成 DB 记录每分钟调用数的全局令牌桶 |
| R3 | 不读 `Retry-After` | 退避时间固定 | 否（报错可见） | Shop 侧可在 `ttsCall` 读 `Retry-After`，改动小，下次动 tts.ts 时顺带做 |
| R4 | 达人出单补名 `ttsGet` 无间隔 | 被限流时该站点本轮停止补名，记到返回报告；未查到的 VID **不写 checked_at**，下轮重查 | 否（只是延后） | 量大时加 350ms 间隔 |
| R5 | `reviews` 单商品失败 | 记前 20 条错误到 `review_shops.last_error`，cron 有错误会发飞书；该商品当天无快照 → 累计差分把两天的新增评价算到次日 | ⚠️ 半静默：日粒度错位一天，总数不丢 | 维持；如出现失败，看飞书 |
| R6 | `tts-export` 每日入库限流 | 有报错发飞书，下轮从游标续跑 | 否 | — |
| R7 | 首页素材授权 24 并发 | 超 10 QPS 时部分条目 5 次重试后显示「API错误」 | 否（结果行可见） | 如常出现，把 `AUTH_MAX_CONCURRENT` 3→2 或 `ADV_CONC` 8→4 |
| R8 | BC 报表「Internal service timed out」（大户） | 不是限流；达人出单已改为二分批次重试 | 否 | — |

---

## 6. 每次改动的核对清单

> **错峰规则（负责人 2026-11-27 定）**：限速风险一律靠**错开调用时间**解决，不加锁、不加全局令牌桶。后续接入新接口或新定时任务：
> - 先查 §4 时间线和 §7.2 分钟槽，挑**同一额度（同一 BC 接口 / 同一店铺同类 Shop 接口）没有人占用**的时间段；
> - 和已有任务冲突时，**改新任务（或冲突方）的执行时间错开**，并同步更新 §4、§7.2、§8；
> - 时间一律写新加坡时间，cron 里写对应 UTC。

1. 跑 `bash tools/check-api-limits.sh`：列出代码里有、本文没登记的接口路径 → 补登记表（调用方、触发、每次调用量、峰值）。
2. 新增**定时任务**：填 §4 时间线，看同一时刻是否与同桶任务叠加。
3. 新增**批量/循环调用**：BC 必须串行（复用 `ttGet`），估算 QPM，加上 §4 同时段其他任务后不超过 `/gmv_max/report/get/` 240 QPM、其他接口 600 QPM；Shop 复用 `ttsCall`（同一店铺 ≥350ms 间隔；1203.516 起按店铺分别计，不同店可并行），Analytics 类按单店 ≤1 次/秒设计。
4. 失败处理：限流失败必须**写进状态表并在下一轮重试**，或**发飞书**，不允许只 `console.error`（Edge Function 日志负责人无权限看，等于静默）。
5. 改完在本文「最后更新」写版本号。

---

## 7. 错峰与优化方案（1127.347 提出，未实施；⚠️ 定时任务实际时间以库内 `cron.job` 为准，AI 只读账号无权读 cron schema）

### 7.1 原则
- **BC 与 Shop 是两套额度，互不影响**；BC 内部按「接口」分别计数（授权 `/tt_video/authorize/`、余额、报表互不影响）。真正需要错开的只有：①同一 BC 接口被多路同时调用；②同一店铺的 Shop 同类接口（Analytics / 订单财务）被多路同时调用。
- 错峰优先用「分钟槽」：每小时内各任务占固定分钟段，手动操作用「通道锁」排队，不靠运气。

### 7.2 每小时分钟槽（建议）

| 分钟 | BC `/gmv_max/report/get/` | Shop 订单/财务 | Shop Analytics |
|---|---|---|---|
| :00–:14 | 新加坡 06–08 点达人出单，完成后才允许历史回补 | — | 取完后补名 |
| :15–:29 | 新加坡 03–05 点 GMV API（至 :28），06–08 点达人出单续跑 | — | 取完后补名 |
| :30–:44 | 达人出单同步续跑 | — | 北京 00:35/01:35/02:35 `reviews`（现状不变） |
| :45–:59 | 新加坡 03–05 点 GMV API（至 :58），06–08 点达人出单续跑 | — | 取完后补名 |

每日任务（1213.612 后现状，见 §4）：03:10 token 刷新、07:00 归因快照（无外部接口）、07:32 授权（BC 授权接口）、07:38 余额（BC 余额/综合报表）、23:00 飞书。

### 7.3 改动清单（按风险分类）

**低风险可直接改（不改数字口径，只改调用节奏/告警）**
| # | 改动 | 解决 | 涉及 |
|---|---|---|---|
| O1 | 达人出单补名只在每小时 :47–:57 跑；视频 Analytics 调用间隔 1 秒（文档 Analytics 参考 ≤1/s） | 补名与 `reviews` 同店 Analytics 叠加；`ttsGet` 无间隔 | `creator-orders-cron.ts`、`creator-orders.server.ts`（需 Publish） |
| O2 | **BC 报表通道锁**：`co_settings` 加 `lock_holder / lock_until`；定时步与页面「立即刷新」抢同一把锁，拿不到就显示「定时同步进行中 x/87」并跟随进度，不再另起一路 | R2 的主要来源：手动+定时两路同时扫 87 个单元，BC 调用翻倍、同一行重复写 | 新 migration + 上述两文件 |
| O3 | 达人出单 `co_state` 某单元连续失败超过 3 小时 → 飞书一条（每天每户最多 1 条） | R1 半静默 | `creator-orders-cron.ts` |
| O4 | `ttsCall` 读 `Retry-After`；同一店首次遇 36009002 后本次调用把间隔从 350ms 升到 1000ms | Shop 限流时更快恢复，reviews 不用整体降速 | `_shared/tts.ts`（🔧 需 Lovable 部署所有引用它的函数：reviews、tts-export、sea-inventory、tts-listing、tts-p0-probe） |

**需负责人拍板（影响时效或操作速度）**
| # | 改动 | 代价 |
|---|---|---|
| D1 | 达人出单前天（SG-2）只在每 6 小时刷一次，今天/昨天仍每小时 | 每小时 BC 调用约减 1/3；前天的晚到花费最迟 6 小时更新（官方：花费最多晚 11 小时） |
| D2 | 达人出单定时步改为每 2 分钟（现 5 分钟），配合 :00–:14、:30–:44 槽 | 一轮更快跑完（现估约 50–60 分钟 ⚠️，可能拖到下一小时）；BC 每分钟峰值不变（仍单路串行） |
| D3 | BC 全局令牌桶：DB 记每分钟 `/gmv_max/report/get/` 调用数，≥180 次/分钟（240 留 25% 余量）时所有调用方等待 | 彻底解决多路叠加（含素材成效对账）；改 `_shared/tiktok.ts`，需部署所有 BC 函数，每次请求多一次 DB 往返（约 50ms） |
| D4 | 首页素材授权并发 3 路 × 8 户 → 2 路 × 5 户（最多 10 并发 ≈ 默认 10 QPS） | 手动授权变慢约 2 倍 |
| D5 | `reviews` 是否把 Analytics 降到 1 次/秒 | ❌ 不建议：PH 734 + TH 635 + VN 437 等约 2,600 次 ≈ 43 分钟，超出三个 8 分钟窗口；实测 2.8/s 未限流，用 O4 自适应即可 |

### 7.4 历史策略，现行调度见 §4（1127.351，负责人 2026-11-27；时间均按新加坡时间）
- 达人出单：只查**当天启用**的广告户（`co_adv_active`：每轮把此刻启用户记到今天，设置里停用时触发器记停用当天）；今天每小时、昨天 0/6/12/18 点、前天 6/18 点那一轮。估算 BC 报表调用每天约 8,200 → 约 2,900（有数据的 9 户 × 30 单元 × 约 10 次 + 无数据 2 户）⚠️ 未实测。**上轮错误**：曾按每单元 5 次估成 1,700。
- 订单/财务入库：每小时 → 每天 3 次，07:00、14:00、20:00 前完成（每时段两次，第二次续跑）。Shop PH/TH 每天约 300 → 约 60–100 次 ⚠️。

## 8. 历史调用量总表（1127.354 估算，1213.606 降频前，不作当前预算）

| 额度 | 任务 | 时间（新加坡） | 每天调用 | 占全部 | 占本额度 |
|---|---|---|---|---|---|
| BC | 达人出单 同步 | 今天每小时；昨天 0/6/12/18 点；前天 6/18 点；只查当天启用户 | 约 2,900 | 51% | 88% |
| BC | 达人出单 历史回补 90 天（1203.476，临时）⚠️ 估算 | 达人出单槽内空闲时 | 合计约 9,000–20,000，分 2–5 天跑完（每天 ≤约 4,000） | — | — |
| BC | 手动（建组/素材成效/导出） | 随用 | 约 300 | 5% | 9% |
| BC | 余额预警 | 10:00 | 约 70 | 1% | 2% |
| BC | GMV MAX 接口取数 `gmv-api-daily`（1130.391 新增，⚠️ 未计入下方合计） | 03:15–05:58 | 约 600–900（月初翻倍）⚠️ | — | — |
| BC | 素材自动授权 | 19:00 | 约 10 | 0.2% | 0.3% |
| Shop | 评论同步 | 00:35/01:35/02:35 | 约 1,350 | 24% | 58% |
| Shop | 达人出单 补名 | 每轮同步后，仅新 VID | 约 480 | 9% | 21% |
| Shop | SEA 库存 | 09:10 + 夜间一次 | 约 400 | 7% | 17% |
| Shop | 订单/财务入库 | 06:40/06:52、13:40/13:52、19:40/19:52 | 约 100 | 2% | 4% |
| Shop | 店铺授权刷新 | 05:17 | 约 10 | 0.2% | 0.4% |
| 合计 | | | 约 5,600（原约 11,100） | | BC 约 3,260（原 8,580）；Shop 约 2,340 |

## 9. 按官方限额核对（Basic，1127.356）

| 维度 | 上限 | 现状 | 占比 | 判断 |
|---|---|---|---|---|
| `/gmv_max/report/get/` 每天 | 80,000 | 约 2,900（达人出单）+ 手动约 200 ⚠️ | 约 4%（降频前约 10%） | 安全 |
| `/gmv_max/report/get/` 每分钟 | 240 | 单路同步跑时约 60–180 ⚠️ | 25–75% | 单路安全；手动刷新 + 定时 + 素材对账三路叠加可超 → 停 5 分钟（R2） |
| `/gmv_max/report/get/` 每秒 | 8 | 单路约 1–3 | 13–38% | 三路叠加可达约 9 > 8 |
| 其他 BC 接口 | 10 / 600 / 864,000 | 均远低于 | <1% | 安全；首页素材授权 24 并发可能瞬时 >10 QPS（R7） |

---

## 10. Lovable Cloud 数据库用量与积分（1214.615 新增）

### 10.1 结论
- 数据库按**活跃小时**计费，约 **0.0775 积分/小时**（= 全天不停 1.86 积分/天 ÷ 24）。空闲约 **5 分钟**后停（⚠️ 估算，Lovable 未公布）；**任何请求都会唤醒**：pg_cron 触发、Edge Function / 服务端路由读写、有人打开网页。
- 实例 **Tiny**（共享 CPU · 0.5GB 内存）已是最小档，且已到资源阈值；负责人 2026-12-04 定**不升级**。所以只能靠「少唤醒、短运行」省积分，不能靠降配。
- 降时长后模型（12-14 时间线，§10.3）约 **5.7 小时/天 ≈ 0.44 积分/天 ≈ 13 积分/月**；降前 11-28～12-11 每天 24 小时 = 1.86 积分/天 ≈ 56 积分/月。⚠️ 模型未计人工打开网页；12-14～12-18 每天对后台实际值核对。

### 10.2 已核验数字与来源

| 项 | 数字 | 来源 / 状态 |
|---|---|---|
| 套餐 | Pro 100 积分/月 $25，续期日 12-23；Cloud 每月赠 20 积分 | ✅ 12-12 Lovable 后台 billing |
| 近 30 天积分 | 213 = 改代码 168 + 运行 45（数据库 32.9、计算 9.83、网络 2.24） | ✅ 12-12 usage-breakdown |
| 数据库日费用 | 11-13～11-22 日均 0.11；11-28～12-11 每天 1.86（封顶 = 24 小时）；12-12 1.37；12-13 0.63（≈8.1 小时，可能未出全） | ✅ 后台逐日 Run credits；12-13 待复核 |
| 每小时单价 | 0.0775 | 由 1.86 ÷ 24 推出 |
| 空闲停机 | 约 5 分钟 | ⚠️ 由日费用与触发记录反推，未核验 |
| `where exists` 空跑也唤醒 | — | ⚠️ 推断（pg_cron 在库内执行），未核验 |
| 积分用完后 | 数据库 / 存储 / 登录 / Edge Functions 暂停，pg_cron 随库停（推断），数据保留，充值后 Wake up | 12-12 后台说明 |
| 库容量 | **3.28GB**（12-14 `pg_database_size`）/ 上限 7.6GB = 43%；11-26 为 2.25GB | ✅ 12-14 ai_db_query 实测 |
| 最大表 | `attribution_run_rows` 1,014MB、`tts_orders` 515MB、`ad_upload_agg_zero` 397MB、`ad_upload_agg_nz` 263MB、`tts_finance_tx` 212MB、`gmv_max_material_agg` 114MB、`attribution_run_keys` 99MB、`co_daily` 98MB | ✅ 12-14 实测（含索引） |

查看入口：Lovable `lovable.dev/settings/billing` → More usage details → 点项目 → Run credits（直接开 `category=run` 链接会卡加载）。触发记录：`select json_build_object(...) from public.cron_req_log`（ai_db_query 多列查询有时只回首列，用 `json_build_object` 包成一列），保留 7 天。

### 10.3 每天的唤醒窗口（12-14 实测触发 + 5 分钟空闲，⚠️ 模型）

| 新加坡时间 | 唤醒来源 | 估算活跃 |
|---|---|---|
| 03:10–04:57 | `shopee-daily` 04:42/04:52 + `shopee-sync` 04:44–04:58（0102.877、0102.886，约多 12–17 分钟 ≈ 0.5 积分/月，估算）+ token 刷新 + `gmv-api-daily` 主窗口 + `reviews-nightly` 04:10/04:20/04:30（1227.817 并入，原 00:35/01:35/02:35 三次单独唤醒） | 约 107 分钟 |
| 06:00–09:00 | 07:32 授权、07:38 余额、07:52 授权素材表、07:56 申样到期、08:00 日报（0102.897，原 08:13–08:50，窗口内不加时长）+ `creator-orders-step` 每 5 分钟检查到 08:55（实际 06:55 已做完）+ overflow + 06:40 订单入库 + 07:00 快照（07:50 失败补跑）+ 07:11–07:29、08:01–08:59 预估毛利（窗口内不加时长）+ 08:56 达人出单月度重算（窗口内不加时长）+ 07:10–07:58 申样预拉（1218.679，窗口内不加时长）+ 08:00–08:59 达人建联同步（1223.744，窗口内不加时长）+ 08:13 需要授权素材写飞书（0102.867，窗口内不加时长）+ 07:30–07:49 财务面板重算（1223.740，窗口内不加时长）+ 视频发布检查每 5 分钟（1223.741，窗口内不加时长）+ 08:00 U 列 + 08:30 授权 + 08:40 申样快过期飞书 + 08:50 余额 | 约 180 分钟 |
| 09:00–21:00 每小时 | `xinpin-u-10min`（13 次 × 约 6 分钟） | 约 78 分钟 |
| 23:00 | `feishu-sync-nightly`（330 秒）+ 视频发布 23:00/23:05/23:10（1223.741，约多 4 分钟 ≈ 0.16 积分/月） | 约 15 分钟 |
| 07:45 | Worker `engrave-ask` 取令牌（`engrave-ask-token` 读 1 次 `tts_shops`，落在 06:00–09:00 窗口内，不加时长） | 0 |
| 08:05 / 12:05 | Worker `engrave-ask` 未发货临期预警（1217.673，用 D1 里 07:45 取的令牌，不调 Lovable） | 0 |
| 12:00 / 17:00 | `engrave-followup`（1215.624 恢复，08:00 那轮落在早晨窗口；1215.625 接入 cron_req_log）+ `creator-orders-midday` 12:02/17:02 只刷今天（11 户×1 天，每分钟一步，⚠️ 估约 6 分钟） | 约 2 × 13 分钟 ≈ 1.1 积分/月（12-21 停 U 列每小时任务后才是单独唤醒；试一周看 cron_req_log 实测） |
| 合计 | | **约 5.7 小时/天 ≈ 0.44 积分/天** |

**已排定 / 待定的下一步**（G49）：
- 约 12-21 停 `xinpin-u-10min`（GitHub 接手后）→ 去掉 09–21 点 13 次唤醒，约省 **3.0 积分/月**。
- 12-19 按 5 天数据定第 2 步（🙋 负责人）：达人出单检查从 08:55 收到约 07:10（实际 06:55 已完成）约省 **4.3 积分/月**（前提：08:30/08:50 两个任务同时挪进 07:10 前，否则 08:30–08:55 仍会唤醒）；评价、飞书同步挪进早晨窗口（评价改时间是口径变更，需负责人确认）。

### 10.4 容量风险（🙋 需负责人知悉）
- 11-26 → 12-14 共 18 天从 2.25GB 涨到 3.28GB，**日增约 57MB**，远高于 1126.320 估的每月约 0.3GB（**上轮估算偏低**）。按这个速度约 51 天后（约 2027-02 初）到 80%（6.1GB）飞书提醒线。
- 最大的 `attribution_run_rows`（1GB）是归因快照明细；是否只保留每月最新 N 版快照，需负责人决定（会影响历史快照回看）。本次只记录，未改。

### 10.5 计算示例（写方案时照这个格式算）

例 1：新增「每天 14:00 拉一次 Shop 退款汇总，跑 1 分钟」——单独时段 → (1 + 5) 分钟 × 0.0775/60 ≈ 0.0078 积分/天 ≈ **0.23 积分/月**；改到 06:45 跟订单入库一起跑 → 额外 0（窗口本来就醒着），但要错开 06:40 订单入库的同店 Shop 订单接口（不同接口，可并行；同接口需排在 06:52 之后）。

例 2：新增「白天每小时检查一次广告余额」——08–21 点 14 次 × 6 分钟 ≈ **3.3 积分/月**；如果检查不需要数据库（只调 BC + 发飞书），放 Cloudflare Worker / GitHub Actions → Lovable 额外 0。

例 3：新增「每 5 分钟全天轮询」——库永不休眠 → 回到 1.86 积分/天 ≈ **56 积分/月**，等于把 12-13 起的优化全部抵消。**禁止**，除非负责人明确批准。
