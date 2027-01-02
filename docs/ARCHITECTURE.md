# 项目架构 — ads-auth (TikTok Feishu Hub)

> 内部工具：从飞书表读素材/人员数据 + TikTok Business API 授权与报表，统一授权、分析、回写飞书表。
> 最后更新：2026-12-13（定时同步）

## 技术栈

- **前端**：TanStack Start（React 19，文件路由）+ shadcn/ui + Tailwind 4 + TanStack Query，由 Lovable 托管部署，运行时为 bun/vite
- **后端**：Supabase Edge Functions（Deno），约 20 个函数
- **数据库**：Supabase Postgres，migrations 在 `supabase/migrations/`
- **鉴权**：自定义口令体系（非 Supabase Auth）——前端 localStorage 存口令，请求带 `x-admin-passcode`/`x-admin-name` 头，Edge Function 用 `_shared/auth.ts` 校验 `app_accounts` 表：**用户名 + 密码一起校验**（1130.397 起：用户名唯一约束 `app_accounts_name_key`，密码可重复；按用户名取一行再比明文 `passcode` 或旧 sha256 `passcode_hash`；不带用户名一律 401），数据库账号优先，匹配不上再看 env `ADMIN_PASSCODE`（root 兜底）；服务端路由的同类校验在 `creator-orders.server.ts` `checkCoPasscode`；按 tab 分配权限（`src/lib/tabs.ts` 为 tab 注册中心；`group` 字段决定左侧导航分组，`NAV_GROUPS` 定义分组，`buildNav` 生成侧栏，只有一个可见页的组直接显示该页；权限仍按单个 tab key）。**三级权限（1221.713）**：管理员（`is_admin`）/ 站长（`tab_permissions` 含 `site-lead`，`_shared/auth.ts` `LEAD_KEY`/`seesAll`）/ 一般用户；`ADMIN_ONLY_TABS`（settings、gmv-attribution-admin、api-test、creator-admin、feishu-data、comments）非管理员即使勾了也不放行（前端 `TabDef.adminOnly` 同步）；一般用户在归因结果同事表 / 发样与素材 / 群发记录只看自己（按账号名 = 同事名）；重算、手动同步、改设置、导入等维护操作 `requireAdmin`，前端按钮变灰。对照表 `src/lib/permissionMatrix.ts`（设置 → 权限对照）。**页面保活**：`AppShell` 不用 `<Outlet/>` 渲染 tab 页，而是按 `router.routesByPath[tab.to].options.component` 渲染所有访问过的 tab 页，非当前页 `hidden`（不卸载，各自记滚动位置，单页 ErrorBoundary）；非 tab 路由（oauth 回调等）仍走 Outlet。登录后空闲逐个 `router.preloadRoute` 预加载可见页代码，`router.tsx` 设 `defaultPreload: "intent"`。tab 页组件不能使用 `Route.useParams/useSearch/useLoaderData`（不在匹配上下文中渲染）

## 页面（src/routes/）

> 2026-12-01（1201.429）导航改为 **达人**（达人建联 · 发样与素材 · 达人出单）/ **投放**（素材授权 · GMV Max 日报 · 新建广告组 · 监控规则 · 余额预警）/ **业绩**（归因结果 · 归因管理）/ **店铺**（数据导出 · 评论查看 · SEA 库存）+ 底部设置 · API测试；tab key 未改。`/material-performance` 改为「GMV Max 日报」：Edge Function `gmv-max-daily` → RPC `gmv_daily_agg`（migration 20261201180000）聚合 `co_daily`，维度 站点/广告户/素材/商品/日期。「数据查阅」`/feishu-data` 不再进导航，两张飞书表预览移到 设置 → 飞书数据（管理员）。全站站点顺序 `src/lib/sites.ts`、金额格式 `src/lib/format.ts`。

| 路由 | 功能 |
| --- | --- |
| `/` index.tsx | 执行授权：拉飞书素材 → 批量授权 TikTok 广告户 → 回写状态 |
| `/material-performance` | 投放分析（0102.867 取代 GMV Max 日报；专题 docs/AD_ANALYSIS.md） |
| `/gmv-max-create` | GMV MAX新建：表单/Excel 批量真实新建 GMV Max 广告组（TikTok 无独立 adgroup 层，等价于建 campaign） |
| `/feishu-data` | 已获取数据查阅（GMV Max 日报等） |
| `/comments` | 评论内容（暂隐藏，API 不支持） |
| `/gmv-attribution` | GMV 归因（管理者视角）：读 Excel 上传按月合并聚合，全量口径（含离职，6 桶口径）；2000 USD 阈值仅展示提示、不自动隐藏，由管理者自行判断是否计入。同事专属查看页留待后续单独加 tab |
| `/gmv-attribution-admin` | GMV 归因·管理视图：月度进度（同上，读 Excel 上传合并聚合 + 唯一 VID 汇总导出）+ Excel 上传归因 + 审查与飞书回写 |
| `/settings` | 人员表 `staff_sheets.left_date` = 离职日，在职口径统一用 `_shared/onStaff.ts`（当月有一天在职即在职，只管显示）；账号管理、人员表、数据同步（AccountsManager/StaffTable/DataSyncCard） |
| `/api-test` | API 测试 |
| `/oauth/tiktok/callback` | TikTok OAuth 回调 |
| `/api/public/hooks/gmv-max-write` | **服务端路由**：GMV Max 写操作与配套只读查询，逻辑在 `src/lib/gmv-max-write.server.ts`：`create`（单行建组，建前用 `/store/product/get/` 预检商品：不可投去掉、被占用整行失败；商品>50 先建 50 再 update 补全；带 `log` 时逐商品写 `gmv_max_import_logs`）、`auth_check`/`auth_grant`（店铺独占授权）、`spend`（近 N 天 组×商品 消耗）、`products`（店铺商品状态）、`log_batches`/`log_get`（导入记录）。页面「GMV MAX新建」4 个 TAB（Excel 批量新建 / 单条新建 / 账户复制 / 记录）全部走这里（Edge Function 部署耗 Lovable 积分）。鉴权：口令 + gmv-max-create 权限（借 `gmv-max-campaign-info` 校验） |
| `/api/public/hooks/gmv-max-cron` | **⏸ 2026-10-12 起暂停**（`GMV_MAX_SYNC_PAUSED=true`，数据库容量告警，GMV Max 官方 API 同步未上线）。**服务端路由**：pg_cron 调用入口，循环驱动 gmv-max-sync 续跑（apikey=anon key 鉴权，5 分钟硬预算） |
| `/api/public/hooks/attribution-cron` | **服务端路由**：每晚北京 23:30 刷新 GMV 归因结果快照（调 `attribution-upload` 的 `refresh`，默认最近 3 个有批次的月份；**cron 带 `skip_if_unchanged`，该月广告表和达人登记都没变化就直接跳过，不重复计算**；apikey 鉴权） |
| `/api/public/hooks/daily-digest-cron` | **服务端路由**（0102.897）：每天新加坡 08:00 唯一一条飞书日报（pg_cron `daily-digest`，08:04 / 08:10 只在没发成功时补发）。其他定时任务不再自己发飞书，改调 `src/lib/notice.server.ts` 的 `notice({job, level:fail/warn/ok, title, lines})` 存表 `daily_notices`；日报再读 RPC `daily_digest_runs`（有没有跑、HTTP 是否成功，任务整个崩掉也能看出来）、`daily_digest_sql_fails`、`review_crawl_runs`，由 `src/lib/daily-digest.ts` 排成 ❌ 失败 / ❗ 需要关注 / ✅ 正常。**新增定时任务**：结果用 `notice()`，并在 `daily-digest.ts` 的 `TASKS` 加一行。没有当场发的例外（0102.899）。整张表放 `detail`（现只有余额表，原样显示在日报最后）。表 `daily_notices`（留 60 天）、`daily_digests`（每天一行，防重发）。下面各路由写的「发飞书」均指存进日报 |
| `/api/public/hooks/feishu-sync-cron` | **服务端路由**：每晚北京 23:00 把四个「读飞书 → 写自己库」的基础同步各跑一次（`feishu-read-connection-stats` 发样及素材统计、`attribution-sync-creators` 达人登记、`attribution-feishu` 的 `sync-targets` / `sync-handovers`）。四步串行且互不影响，任一步失败发飞书机器人通知，运行状态写 `gmv_max_sync_state.id='feishu_nightly_sync'`；body 可传 `{only:["creators",...]}` 只跑其中几步（apikey 鉴权，单步 4 分钟超时） |
| `/api/public/hooks/balance-alert-cron` | **服务端路由**：每天北京 10:00（pg_cron `balance-alert-daily`，`0 2 * * *`）先同步 ECO 余额（`eco.server.ts`），再调 `balance-alert` refresh（分片续跑）→ notify，开关开且可用天数 < X 的广告户由本路由经 `FEISHU_BOT_WEBHOOK` 发到**与每日自动授权通知同一个群**（消息由 `balance-alert` build_message 组装，Edge Function 自身不发飞书）；每天都发：交互卡片列出所有开了监控的户（按日耗倒序，可用天数红 < X / 黄 X~X+5 / 绿），卡片头 有户用光红、有户 < X 黄、否则绿。apikey 鉴权；页面「发送到飞书」按钮带口令头 + `{manual:true}` 调同一路由，口令转给 Edge Function 校验，不刷新、强制发送 |
|  | ↳ **失败不静默、不用旧数据（2026-11-10）**：每天必发；ECO 同步失败/超 26h/未配置 → 卡片标题红 + 置顶原因；任务异常 → 单独红色失败卡片；ECO 同步失败即作废 `eco_balances` 全部行（fetched_at=1970），成功则作废本次列表外的户；刷新超时未更新的户清空余额与可用天数并注明 |
| `/sea-inventory` | SEA库存监控：海外仓库存按销量分配到 listing、国内仓补货；计划需人工确认后经 TikTok Shop API 执行（见文末「SEA 库存监控」） |
| `/api/public/hooks/authorize-cron` | **服务端路由**：每日 08:00 自动授权入口，循环 feishu-read → authorize-batch → feishu-writeback，结束发飞书机器人通知（apikey 鉴权，10 分钟硬预算 / 最多 4 轮） |

`routeTree.gen.ts` 自动生成，禁止手改。

## Edge Functions（supabase/functions/）

- **飞书侧**：`feishu-read`（素材表，「建联-姓名」sheet，读 A2:W，P=VID / Q=授权码 / K=SKU / N=登记日期）、`feishu-read-sku` / `feishu-read-editors` / `feishu-read-bd-vids`、`feishu-writeback`（回写授权状态到 V=投放日期 / W=状态）、`staff-sheets`
- **TikTok 侧**：`tiktok-oauth-init` / `tiktok-oauth-exchange` / `tiktok-connection-save` / `tiktok-connections`（token 管理，存 `tiktok_connections`）、`bc-list-advertisers`、`authorize-batch`（核心：素材授权）
- **GMV Max**：`gmv-max-sync`（**⏸ 2026-10-13 起函数内 `GMV_MAX_SYNC_PAUSED=true`，直接返回 423 不写库**；拉报表写 `gmv_max_vid_daily`，单 token 串行、≤3 QPS、80s 预算、返回 remaining_* 支持续跑）、`gmv-max-raw-export`（只读按时间段导出：单广告户、最多 365 天、PRODUCT_GMV_MAX campaign×商品组×VID×天原始字段；逻辑在 `_shared/gmv-max-export.ts`，按 30 天切窗；`format:"json"` 分片续跑返回 `{rows,next_cursor,campaign_totals,errors}`，前端 `src/lib/gmvMaxExport.ts` 循环到 next_cursor 为空后本地生成 xlsx/csv 并与 campaign 级汇总对账；默认 CSV 模式单次跑完，跑不完报错提示改用 json；campaign/get 未列出但有数据的 campaign 状态标 NOT_LISTED）、`gmv-max-query`、`gmv-max-daily-report`（服务端聚合）、`gmv-max-live-status`（按广告户+Campaign+商品+VID 直接查询 TikTok BC，不读写 GMV 明细表）、`gmv-max-adgroup-create`（写接口：透传 POST `/campaign/gmv_max/create/`，真实新建 GMV Max campaign/广告组，会产生真实花费；不做字段校验，供 API 测试页手填完整 TikTok GmvMaxCreateBody JSON）、~~`gmv-max-adgroup-batch-create`~~（1126.315 已删除代码，建组改走服务端路由 `/api/public/hooks/gmv-max-write`）
- **评论**：`tiktok-comments-sync` / `tiktok-comments-translate`（暂停用）
- **GMV 归因**：`attribution-sync-creators`（读建联表 D用户名/E昵称/N登记日期 + 授权记录归档 + 剪辑表 → `creator_registry`，保护期解析 → `creator_ownership`）、`attribution-run`（月度归因报表，RPC `gmv_attr_monthly_agg` 聚合 + 归因引擎，view=admin/user；代码保留，两个前端页面暂不再读它，见下）、`attribution-upload`（Excel 上传 create/append/finalize/list/get/delete，文件名「站点 MAX yyyymm.xlsx」；`get` 传 `{month,merged:true}` 按月合并全部站点，是当前两个「GMV 归因」页面的实际数据源；`finalize` 由 `attribution_finalize_upload` 在数据库内原子完成归并、汇率校验、金额汇总和置 READY，不再把数万条归并结果读回 Worker；另有 `list_exchange_rates`/`save_exchange_rate` 维护 `gmv_exchange_rates`、`export_vid_summary` 按国家×VID×商品ID 聚合导出唯一 VID 汇总、`unmatched_trend` 按国家×达人昵称聚合最近 12 个月 UNMATCHED 桶 GMV、`diagnose` 归因口径自查[逐批次统计商品卡/VID命中/昵称同站点命中/昵称异站点/从未登记 + 站点写法对照 + 结论提示]；**上传与归因已解耦**：finalize 只归并并维护批次汇总，不写任何归因结果，归因结果由月度快照生成）、`attribution-feishu`（write-progress/write-reviews/read-judgments/submit-judgment/sync-targets/sync-handovers/write-ownership/list-reviews，对应飞书主表格内 5 个 sheet：归因进度/归因审查/GMV目标/站点交接/达人归因表；`submit-judgment` 是网页端「归因审查」面板直接判定的入口，立即写 `attribution_review`+昵称类同时写 `creator_alias` MANUAL，并尽力同步回飞书表对应行，飞书失败不影响数据库判定）
- **归因快照（第二层）**：`attribution-upload` 的 `refresh`/`report`/`report_detail`/`runs` 四个 action —— `refresh` 跑一次「全站点全人员」归因并把结果写进 `attribution_runs`+`attribution_run_rows`（cron 带 `x-cron-key` 免口令），`report` 读该月最新 READY 快照供前台秒开，`report_detail` 从快照明细表下钻（不重算），`runs` 列快照历史
- **ECO 代理商后台**：**2026-11-10 起只在 Lovable 服务端访问**（Supabase 出口被 ECO 拦截，Cloudflare 出口正常）。`src/lib/eco.server.ts`（登录 `/api/auth/login` 换 Bearer token、令牌缓存 `balance_alert_settings.eco_token` 一天一登、二次验证 402→发码 scene=5→带 twoFactorAuth 再登并存 `eco_device_id`、拉 `/api/adaccount/list`；可用余额 = totalBalance − frozenBalance）→ 写表 `eco_balances`；入口路由 `/api/public/hooks/eco`（sync/status/2fa_send/2fa_verify；cron 凭 apikey 仅 sync，页面凭口令经 Edge `balance-alert` 的 `auth_check` 校验）；凭据为 Lovable 服务端环境变量 `ECO_USERNAME`/`ECO_PASSWORD`。`balance-alert` 只读 `eco_balances`（超过 24h 的行不用）；`_shared/eco.ts` 只剩 `debug_eco_ping` 用来测 Supabase 出口是否解封
- **账户余额预警**：`balance-alert`（list/save_settings/toggle/refresh/build_message/mark_alerted/debug_balance/debug_eco；余额优先 ECO 后台，ECO 列表外的户再走下述 TikTok 规则；cron 只放行 refresh/build_message/mark_alerted）。余额：两个接口都拉（BC `/advertiser/balance/get/` page_size ≤50，只列该 BC 有管理员权限的户；`/advertiser/info/` balance），取值规则见 `_shared/balance-alert.ts` 的 `pickAvailableBalance`：代理商信用额度户现金恒 0，可花额度 = BC 预算剩余（budget_remaining / budget−budget_cost，日预算不用），有现金时与现金取小；现金 0 且无预算、或 BC 未列出且 info.balance=0 → null 不预警；BC 原始标量字段逐户写进 `balance_source`；`debug_balance` 返回原始响应。实测（2026-11-09）BASIC spend 与 ECO 后台总消耗一致，已含 GMV Max；日耗窗口 = 最近 10 个完整北京自然日，单日 = max(BASIC `/report/integrated/get/` AUCTION_ADVERTISER spend, GMV Max `/gmv_max/report/get/` cost，需 shop_id)；日耗 0 或 < 正日耗中位数×`abnormal_ratio`(默认 0.3) 的天剔除后求均值；可用天数 = 余额/正常日均。纯函数在 `_shared/balance-alert.ts`（含单测）。表 `balance_alert_settings`(单行：threshold_days/abnormal_ratio/feishu_chat_id) + `balance_alert_accounts`(每户开关 + 最近快照)。`balance_alert_settings.feishu_chat_*` 两列已弃用（改走 webhook 群），保留不读。近 10 天日耗全 0 的户余额 ≤0 也不预警（日均不存在 → 可用天数 null），也不进「算不出」提示。**GMV Max 换户（1125.278）**：`list` 时按站点（`advertiser_countries.country`，没有则按户名结尾「-站点」）比较各户窗口内日耗（`classifySwitch`）：当前户 = 最后消耗日最晚者；其余户之后没消耗（或没权限取不到）= 不在跑；当前户首个消耗日不是窗口首日 = 换户日。新户 role=current：换户当天不计，从次日整天算日均/可用天数，卡片与页面标「换户第 N 天」（换户日=第1天）；旧户 role=switched_out：不显示余额、不进预警与「算不出」提示，卡片底部灰字提示、页面默认折叠；换户日滑出 10 天窗口后不再识别。无换户时不在跑的户 role=idle（同样隐藏/折叠）。只在读取时计算，`balance_alert_accounts` 仍存原始统计
- **飞书达人建联登记表脚本（1213.606）**：`xinpin-tuiguang-calc`——`tables:["u"]` 读全部「建联-*」表算「其他同事已建联」(U 列) 整列回写数值（cron `xinpin-u-10min` 沿用旧名，新加坡 08:00–21:00 每个整点执行，含首尾共 14 次 → `/api/public/hooks/xinpin-calc-cron`）；`tables:["xinpin","chanpin"]` 算新品推广/产品推广计划统计（备用，负责人已用公式）。`dryrun` 与表内值逐格对比；写源表需 `XINPIN_ALLOW_SOURCE_WRITE`/`confirm_source_write`。纯计算 `_shared/xinpin-calc.ts`、编排 `_shared/xinpin-run.ts`（node 可直接跑）。详见 `docs/XINPIN_CALC.md`
- **其他**：`app-accounts`（账号 CRUD）、`data-preview`
- **共享**：`_shared/auth.ts`（口令校验 + service role client）、`_shared/feishu.ts`（tenant token、分页读 sheet、CORS；readRange 支持自定义分块行数，**默认 valueRenderOption=ToString——所有单元格按文本取值**，否则飞书会把 19 位 VID / 商品ID 等纯数字 ID 当 JSON number 返回，超出 JS 2^53 精度被静默改写成末尾补 0 的错值）、`_shared/tiktok.ts`（TikTok GET/POST 限速、超时与退避重试：`ttGet` 只读、`ttPost` 写调用需调用方传 TikTok 要求的幂等 `request_id`）、`_shared/gmv-max-adgroup.ts`（`findConnectionsForAdvertiser`/`createGmvMaxCampaign`/`genRequestId`，`gmv-max-adgroup-create` 与 `gmv-max-adgroup-batch-create` 共用：按广告户找可用授权，逐个 token 重试到某个有 GMV Max 写权限的为止）、`_shared/cells.ts`（cellText/parseDate）、`_shared/attribution.ts`（归因引擎纯函数：瀑布归因/保护期/站点交接分段/VID推断别名/VID>>32 发布时间；昵称类查表统一走 `lookupIdentity`：先「站点+归一化名」精确匹配、落空按全局键兜底）、`_shared/attribution-report.ts`（归因上下文加载 + 汇总 + 月度报表）
- **Cron bypass**：`gmv-max-sync` / `feishu-read` / `authorize-batch` / `feishu-writeback` 均支持 `x-cron-key` header（值=vault secret `gmv_max_cron_secret`，通过 `verify_gmv_cron_key` RPC 校验），用于跳过 admin 口令校验，仅给上述两个 cron 路由使用

## 数据库主要表

`app_accounts`（账号/权限）、`staff_sheets`、`staff_vid_map`、`sku_product_map`、`advertiser_countries`（含 shop_id，即 GMV Max 建单用的 store_id）、`tiktok_connections`（token + bc_id/bc_name，bc_id 即 GMV Max 建单用的 store_authorized_bc_id）、`gmv_max_vid_daily`（明细大表，country×advertiser×campaign×item×day）、`gmv_max_vid_meta`（+posted_at 发布时间）、`gmv_max_sync_state`、`authorize_cron_state`（每日自动授权运行记录）、`tiktok_comments`(+sync_state)

**GMV 归因**：`creator_registry`（达人登记原始行，按 source_sheet 全量重建）、`creator_ownership`（昵称/用户名→BD 保护期解析结果；**1225.783 起按站点分 3 组解析**，见函数内 `RESOLVE_GROUPS`；**1129.375 起整表原子替换**：先分批写暂存表 `creator_ownership_next`（batch_id），再 RPC `swap_creator_ownership(batch)` 单事务删旧 NICKNAME/HANDLE 插新，中途失败正式表保持上一版；`attribution-sync-creators` 读表与解析分开调用，解析只在 `resolve_only` 那一次做）、`site_handovers`（站点交接，昵称归因按发布时间分段）、`creator_alias`（别名：VID_INFERRED 自动推断 / MANUAL 人工判定，MANUAL 永不被自动覆盖）、`attribution_review`（审查项，review_key 幂等，回写飞书+读回人工判定；status：OPEN 待人判 / RESOLVED 人工已判 / AUTO 规则已定（1203.528，不计待处理、不写飞书）/ STALE 重算后不再出现；引擎 ReviewItem.auto 决定 OPEN/AUTO，人工判过的不覆盖）、`gmv_targets`（月度目标）、`ad_uploads`+`ad_upload_rows`（Excel 上传批次与原始行；attr_* 四列自 2026-09-10 起废弃不再读写；重复判定的粒度是**文件**不是月份：同 country+month+**file_name** 的 UPLOADING/READY 记录不可重复，`replace_existing` 也只按这三者删旧再插；同站点同月的多个分段文件（不同文件名）各自独立成批次，报表按月相加，互不覆盖；`ad_upload_rows.upload_id` 是 ON DELETE CASCADE，`delete` action 支持单个 / `upload_ids` 批量 / `all:true` 清空）、`gmv_exchange_rates`（币种→usd_rate，语义=1 美元兑多少本币，折美元=本币/usd_rate；未配置的币种 finalize 时直接拦截，不静默丢弃）、`ad_upload_agg`（**第一层**：按 (upload_id,VID,达人昵称,商品ID,内容类型,币种) 归并的行，归因的唯一输入单位，由 RPC `attribution_build_upload_agg` 在数据库内重建。**1126.314 起是视图**（migration 20261126170000）= `ad_upload_agg_nz`（至少一项花费/GMV/订单/曝光/点击非 0 的行，原表改名）UNION ALL `ad_upload_agg_zero`（全 0 行窄表：批次/站点/月/VID/昵称/商品ID/内容类型/币种/发布时间/原始行数，金额在视图里补 0、汇率按当前启用汇率补）；读方不变，**写入必须写 nz / zero 两张表**（只经 attribution_build_upload_agg[_part]，不要对视图做 INSERT/UPDATE/ALTER）；本地用 2026-10 四站点 36,053 行实测 20 项读结果改前改后逐字相同）、`attribution_runs`+`attribution_run_rows`（**第二层**：一次全站点全人员归因的结果快照与明细，带历史；每月保留最近 10 条，RPC `attribution_runs_prune`）；RPC `gmv_attr_monthly_agg`（月度按 vid×账号×内容类型×国家×货币 聚合）、`attribution_unmatched_trend_json`（数据库内汇总指定月份的 UNMATCHED 达人 GMV，并以单个 JSON 结果返回以绕过接口默认 1000 行上限；Edge Function 逐月调用后合并 12 个月，避免单条 SQL 超时） **容量策略（2026-10-13 起）**：`ad_upload_rows` 只是归并前的中转，`finalize` 成功后由 RPC `attribution_purge_upload_rows` 删掉该批次原始行，在线只保留 `ad_upload_agg`（归并层）+ `attribution_run_*`（快照层）；原始 Excel 由上传人本地留存，已清理批次不能「重新归并」，改口径需删批次重传。

## 关键数据流

1. **授权流**（手动）：飞书素材表 → `feishu-read` → 前端筛选 → `authorize-batch`（TikTok API）→ `feishu-writeback` 回写状态列
2. **自动授权流**：pg_cron(北京 08:00) → `/api/public/hooks/authorize-cron` → `feishu-read` → `authorize-batch`（最多 4 轮收敛，无授权账号不参与）→ `feishu-writeback` → 飞书自定义机器人（`FEISHU_BOT_WEBHOOK`）富文本通知（有「无授权账号」时按同事列出行号 / 国家 / 达人 / VID 和怎么改，登记超过 7 天的只报条数，`src/lib/authorize-notice.ts`）→ upsert `authorize_cron_state`
2.5. **飞书基础数据自动同步流**：pg_cron(北京 23:00) → `/api/public/hooks/feishu-sync-cron` → `feishu-read-connection-stats`（发样及素材统计）+ `attribution-sync-creators`（达人登记）+ `attribution-feishu` 的 `sync-targets` / `sync-handovers` → 各自写库 → 有失败时发飞书机器人通知 → upsert `gmv_max_sync_state('feishu_nightly_sync')`
3. **报表流**：pg_cron → `/api/public/hooks/gmv-max-cron` → `gmv-max-sync`（循环续跑）→ `gmv_max_vid_daily` → `gmv-max-daily-report` 聚合 → 前端
4. **Token 流**：OAuth 授权 → callback → `tiktok-oauth-exchange` → `tiktok_connections`
5. **归因流**：`attribution-sync-creators`（飞书 3 处登记 → registry + 保护期解析）→ `attribution-run`/`attribution-upload`（归因引擎瀑布：商品卡单列 → VID 强匹配[BD/剪辑] → BD 昵称路径[人工别名>建联归属>VID推断别名]+站点交接按发布时间分段 → 无建联）→ 前端进度板 / `attribution-feishu` 回写飞书（进度快照、审查项、达人归因表）→ 人工在「归因审查」J 列裁决 → read-judgments 读回。发布时间三级来源：上传表内列 > gmv_max_vid_meta.posted_at > VID>>32 时间戳兜底。**当前两个「GMV 归因」前端页面实际只走 Excel 上传这条支路**：`attribution-upload`(finalize) 单文件归因回填 `attr_*` → `get{month,merged:true}` 按月合并全部站点站点重新聚合展示，不重跑引擎；`attribution-run`/`gmv_attr_monthly_agg`（官方 API 数据）链路代码保留，留待后续接回官方数据时再启用。

## 已知约束 / 风险点

- TikTok API：≤3 QPS、429 指数退避；Edge Function 80s 软超时靠 remaining_* 续跑机制兜底
- 飞书 values v2 单响应 ~5000 cells，`readRange` 已做 500 行分块
- `gmv_max_vid_daily` 行数线性增长，性能优化路线见 `.lovable/plan.md`（索引→rollup→分区）
- 删除-重插写入模式：sync 先按 (country, advertiser_id, stat_date) 删旧再 upsert，改动需保持幂等
- 2026-09-10 归因口径：①**上传与归因解耦**——上传只落库+归并，归因结果不再固化，每次出报表按当下 `creator_*` / `site_handovers` 现算；同步达人登记后刷新报表即生效，不需要重传广告表或重跑批次。②**站点写法一律英文简写**（PH / TH / VN / MY / SG / MX-AR / US / JP…），不做任何汉字站点匹配或换算；`create` 拒收含汉字的站点，`attribution-sync-creators` 把汉字站点写法计数返回给前端提示改飞书。③**飞书读取一律 ToString**：纯数字 ID 必须按文本取，见 `_shared/feishu.ts`。
- 2026-09-09 归因口径：①**站点按字母精确匹配，无任何跨站点兜底**——`lookupIdentity` 只查 `identityKey(站点, 归一化名)`。飞书建联表 C 列 / 剪辑表 D 列填的都是站点代码（PH / TH / VN / US / MX-AR），与上传文件名同源。名字对得上但站点对不上的行归 UNMATCHED，由 `attribution-upload` 的 `site_mismatch` action 单独列表（前端 `SiteMismatchTable`，挂在「GMV 归因·管理 → 月度进度」下方）供人工确认，不在归因里静默改判。该 action 用 `creator_ownership` + `creator_alias` 按名字建索引，**只用于诊断、不参与归因**，且读的是已落库的 `attr_bucket`，对历史批次直接生效不用重传。②`KPI_MIN_SITE_USD` 由 2000 改为 **0**（关闭阈值，临时口径），`counted_gmv` = 全部 GMV，前端在阈值 ≤0 时不再显示阈值提示；要恢复把它改回 2000 即可。

- 2026-09-09 Excel 取数口径与诊断：`src/lib/adExcel.ts` 的数字解析由 `parseNumeric` 统一处理（千分位 / 币种符号 / 不换行空格 / 全角数字 / 括号负数），并统计「原文非空但解析不出数字」的金额单元格数——旧实现把这类单元格静默记 0，整列取错时表面看不出异常。`ParsedFile.totals` 新增 `gmvRows`（GMV 非 0 的行数）与 `byCurrency`（按行内「货币」列分组的原币种小计），`ParsedFile.diagnostics` 暴露「缺货币列 / 解析失败单元格 / 未识别表头」，上传页解析后直接告警。**「货币」列已列入 `REQUIRED`，缺失时 `parseAdExcel` 直接 throw 阻断上传**（此前会默认 USD，`findMissingCurrencies` 也不报错，非美元站点 GMV 被当成美元放大几十倍）；列在但单元格为空的行仍按 USD 计并单独告警。业务上目前只应出现 USD / THB（`EXPECTED_CURRENCIES`），迁移 `20260909160000_seed_thb_exchange_rate.sql` 预置 USD=1、THB=32.5。`AttributionReport.non_usd` 每项加 `usd_rate` / `gmv_usd`：`usd_rate=null` 才是「缺汇率未计入」，有值表示已折算计入（旧 UI 一律显示成「未计入」，是误报）。

- 2026-07-11 review implementation: `20260711000000_gmv_attribution_review.sql` adds country-scoped creator identity, configurable USD rates, goal-group fields, and immutable attribution batches/detail snapshots.

## GMV 归因两层存储（表结构备查）

> 以下三张表/两个函数的建表 SQL 已在 Supabase 执行完毕，按项目约定删除了 migration 文件，
> 结构记录在这里备查。**再有 DB 改动仍然新建 migration 文件，跑完再删。**

- `ad_upload_agg`（**第一层：原始数据**）：`upload_id`(FK→ad_uploads, CASCADE) / `country` / `month` /
  `vid` / `account_name` / `product_id` / `creative_type` / `currency` / `posted_at`(组内最早) /
  `rows_count` / `cost` / `gross_revenue` / `orders` / `impressions` / `clicks`；
  唯一键 `(upload_id, vid, account_name, product_id, creative_type, currency)`，索引 `upload_id` / `(month,country)` / `vid`。
  **只存可相加的数值**，ROI/CTR/CVR 这类比率不存，出报表时用汇总后的分子分母重算。
- `attribution_runs`（**第二层：结果快照**）：`month` / `source`(CRON|MANUAL|UPLOAD) / `triggered_by` /
  `status`(RUNNING|READY|FAILED) / `upload_count` / `agg_rows` / `raw_rows` / `staff_count` /
  `total_gmv` / `total_cost` / `total_orders` / `summary`(jsonb，完整 AttributionReport) / `error` /
  `started_at` / `finished_at`；索引 `(month, finished_at desc)` / `(status, started_at desc)`。
- `attribution_run_rows`（**第二层：快照明细**）：`run_id`(FK→attribution_runs, CASCADE) + 归并行的全部字段 +
- `attr_margin`（1227.808，归因结果「预估毛利」，站点 × 月份一行，只有 service_role 可读写）：`orders` / `ads` 由 `attr_margin_pull` 库内汇总，`result` 由服务端路由 `/api/public/hooks/attr-margin`（仅管理员）算好存回。口径见 `docs/ATTR_MARGIN.md`
  `cost_usd` / `gmv_usd`（按快照生成时的汇率折算）+ `bucket` / `staff` / `role` / `match_type` /
  `handover_applied` / `posted_at` / `posted_at_source`；索引 `(run_id,bucket,gmv_usd desc)` / `(run_id,staff,gmv_usd desc)`。
- RPC `attribution_build_upload_agg(_upload_id uuid) → (agg_rows, raw_rows)`：在数据库内按
  站点×VID×达人昵称×商品ID×内容类型×币种 重建某批次的归并行（service_role only）。
- RPC `attribution_runs_prune(_month text, _keep int default 10)`：每月只保留最近 N 条快照（service_role only）。
- pg_cron job `attribution-snapshot-nightly`：1206.587 起只保留 job 7，`0 23 * * *`（新加坡 07:00），body `{"offset":0,"count":1}` → `/api/public/hooks/attribution-cron`；job 25 `-2`（07:20）与 job 26 `-3`（07:40）已停用（active=false），定义保留。历史快照与手动重算不变。路由未改，offset=0 实际选择最近一个有 READY 上传的月份，当前为当月；未严格限制日历当月。
- pg_cron job `attribution-snapshot-retry`（1227.815）：`50 23 * * *`（新加坡 07:50），body 加 `only_if_missing: true` → 同一路由；当天 07:00 后该月已有 READY、或 10 分钟内有心跳的 RUNNING 就跳过，否则重算。
- pg_cron job `feishu-sync-nightly`：`0 15 * * *`（北京 23:00）→ `/api/public/hooks/feishu-sync-cron`。
  **刻意排在快照之前半小时**：快照按「当下的登记数据」现算，先同步登记/目标/交接，当晚快照才吃得到当天的新数据。
  Edge Function 侧的 cron 免口令统一走 `_shared/cron.ts` 的 `cronAuthed(req)`（`x-cron-key` → `verify_gmv_cron_key` RPC）；
  `attribution-feishu` 只对 `sync-targets` / `sync-handovers` 放行 cron 身份，回写飞书类 action 仍必须带管理口令。

## GMV MAX 素材接口抓取（归因用：阶段 A 对账 + 阶段 B 虚拟上传，来源开关默认 Excel）

- 服务端路由 `/api/public/hooks/gmv-max-material`（逻辑 `src/lib/gmv-max-material.server.ts`，直接 import `supabase/functions/_shared/tiktok.ts` 的 `ttGet` 与 `gmv-max-report.ts` 的 `fetchReport`）；鉴权借 `attribution-upload` 的口令校验（归因管理页权限）。
- `gmv_max_material_batches`：一次 站点×月 抓取（`advertisers` jsonb 存每户进度与 campaign 级合计，`fields` 存接口实际返回的字段/内容类型/币种，`report` 存对账结果）。
- `gmv_max_material_agg`：campaign × 商品组 × item_id 的月合计（只存金额非 0 行），唯一键 `(batch_id, advertiser_id, campaign_id, product_id, item_id)`。
- `gmv_max_adv_daily`：广告户 × 天 消耗（换户检测用），主键 `(advertiser_id, stat_date)`。
- 三表 RLS 开启无 policy（仅 service_role）；与 `ad_uploads` / `ad_upload_agg` 完全独立，归因不读。页面入口：归因管理 → Excel 上传 → 「接口对账」TAB（只在打开并点击时请求）。
- **阶段 B ①（1130.391）接口数据进入归因的方式 = 虚拟上传**：`gmv_api_upload_build(batch_id)` 把接口批次 + `co_vid`（handle / 发布时间，与达人出单共用）写成一份 `ad_uploads.source='api'` 的上传，走 Excel 同一归并函数进 `ad_upload_agg`；归因引擎与快照流程不改。
- 来源开关 `attribution_source_mode(country, month, source)`，默认 excel；触发器 `ad_uploads_source_guard` 让非当前来源的上传停在 `STANDBY`（不是 READY → 归因不读），保证同一 站点×月 不会 Excel 与接口重复计入。切换：`select public.attribution_set_source('PH','2026-11','api','负责人');`
- 每日任务：pg_cron `gmv-api-daily` → `/api/public/hooks/gmv-api-daily-cron`（`src/lib/gmv-api-daily.server.ts`），进度 `gmv_api_daily`（每天×站点×月），自防重入 `gmv_api_daily_state`；失败 / 超门槛发 `FEISHU_BOT_WEBHOOK`。 新加坡 03:15–05:58 保留每小时 :15–:28 和 :45–:58 的检查窗口。有效租约内不发请求，全部站点终态且通知流程写入当天 notified_date 后停止，若任务重新打开则可续跑。处理中复用已读进度，仅在全部终态时再次核对站点。
- 「接口对账」只与 `source='excel'` 的上传（READY 或 STANDBY）比。

## GMV 归因 V3（阶段 1–2 已落地，引擎尚未切换）

按 `GMV_ATTRIBUTION_V3_PLAN`（v3.0）推进。**到阶段 2 为止，归因数字与切换前完全一致**——新表已建、数据已生成，但归因引擎（`attribution-run` / `attribution-upload` / `_shared/attribution.ts`）仍然读 `creator_ownership` 的单值归属。

### 阶段 1：纯函数测试基建
- `supabase/functions/_shared/attribution.test.ts`（35 例）固化**现有行为**，与 V3 规范不一致处用 `// V3:` 注明将来要改成什么；
- `supabase/functions/_shared/identity.test.ts`（27 例）覆盖身份层与区间生成，用例编号对应计划 §九测试矩阵；
- 零依赖：不引 vitest/jest，也不引 std/assert（deno.land 在云端会话不可达），断言函数写在测试文件内。
- 跑法：`deno test supabase/functions/_shared/`

### 阶段 2：事实层 / 身份层 / 区间层建模（只生成不使用）
| 层 | 表 | 说明 |
|---|---|---|
| 事实层 | `staff_site_permissions` | 同事×站点的权限区间 `[start, end]`（闭区间，end_date = 最后一天）。**1203.505 起由「同步站点交接」从飞书「BD剪辑奖金表测算 → 绩效配置表」H:M 全量重建**（每行 = 新BD × 站点 × 开始～结束，「至今」= 空；交接后原BD 仍写「至今」→ 结束日补为交接开始日 − 1）；原为 11 月一次性导入。同人同站点区间不得重叠（EXCLUDE gist） |
| 事实层 | `site_permission_enforcement` | 站点权限校验的灰度开关，**阶段 2 全部留空 = 校验未启用**；启用后该站点无权限记录 = 无权限 |
| 事实层 | `attribution_exclusion_rules` | 「都不算」长期规则：VID 非空只按 VID 精确匹配；VID 为空则站点必填 + 昵称/用户名联合命中 |
| 事实层 | `attribution_manual_rules` | VID 级人工强归因，永久有效可停用 |
| 事实层 | `attribution_manual_decisions` | 人工达人判定**事实**（与派生区间分离，区间重建不会抹掉人工判定） |
| 事实层 | `creator_identity_edges` | 身份证据边，append-only；人工否决错误合并靠把边标 `REJECTED` |
| 半持久 | `creator_entities` | `creator_id` 分配表，一经分配永不重新随机生成；合并时保留创建更早的一方，另一方记 `merged_into` |
| 派生层 | `creator_identity_aliases` | 达人历史昵称/用户名，每次从边重算；`UNIQUE(site, identity_type, normalized_value)` |
| 派生层 | `creator_attribution_stages` | 达人「新素材」归属区间，`daterange [start,end)` + `EXCLUDE USING gist` 防重叠 |

- 纯逻辑在 `_shared/identity.ts`（并查集算身份分量、`creator_id` 稳定分配、字段级最新值）与 `_shared/stages.ts`（发样/回收双事件、90 自然天保护期、交接 > 人工判定 > 90 天的事件优先级）；
- 生成入口 `attribution-identity-build`（`action=build` 全量重建 / `action=report` 只读差异），前端在「GMV 归因·管理」页的「达人身份层 · 归属区间预演」面板；
- 对账视图 `creator_stage_ownership_diff`（区间末段 vs 现有单值归属）、`attribution_posted_at_gap`（计划 §7.5：历史数据缺「发布时间」的影响面）；
- 站点交接同步已按计划 §7.2 过滤「原BD=无」的初始分配行（那类行会让引擎去找一个名叫「无」的 BD），这些行只写入 `staff_site_permissions`（同一次同步，1203.505）。

### 尚未做（阶段 3 起）
发布时间改必填 + `posted_site_date`、归因弃用 VID 反推发布时间、引擎改读身份层与区间、站点权限校验、`PENDING`/`EXCLUDED` 两个桶、`pickVidOwner` 按 `staff+role` 去重、冲突表阻塞/提示分离、二级归属分类。这些都会改变归因数字，按计划 §八逐项单独提交、单独验收。

## 人工归因白名单（2026-12-01，1201.423，最高优先级）
- 表 `attribution_whitelist`（migration 20261201150000）：维度 VID / NICKNAME / HANDLE × 动作 ASSIGN（归给）/ EXCLUDE（不归给）× 同事，可选站点（'' = 全部）与起止月 YYYY-MM；自然键 (dim, match_key, country, action, staff_name) 唯一。原 `attribution_manual_rules` / `attribution_manual_decisions`（0 行、引擎从未读取）不再使用。
- 引擎：`_shared/attribution.ts` `matchWhitelist` 在 `attributeRows` Pass 1 最前面执行（商品卡/其他类型不参与）。归给 → bucket STAFF、match_type **MANUAL**；同行多条归给取 VID > 用户名 > 昵称最具体一级，同级多人 = 不生效 + 审查项 `WHITELIST_CONFLICT`；不归给 → 该同事的 VID 登记不参与匹配，昵称路径依次跳过（人工别名 → 建联归属 → VID 推断别名，交接后落到他也跳过），都没有 → UNMATCHED；同一人归给与不归给同时命中，归给优先。同事填「任何人」（`WL_ANYONE`，只能配不归给）= 不归给任何同事 → 无建联；它所在维度 ≥ 最具体的归给维度时压过归给（1201.426）。用户名规则经 `creator_registry` 用户名↔昵称、`co_vid` VID↔用户名展开（`loadWhitelistIndex`）。月份按快照月（`AttrContext.month`）或行 month。
- 飞书：「BD剪辑奖金表测算」表格（`WBFEsGC5PhM1e8tggr6crXy0nXb`）sheet「人工归因意见」A 维度 B 值 C 站点 D 动作 E 同事 F 起始月 G 结束月 H 状态 I 原因 J 填写人 K 系统校验。**飞书为主表**：`attribution-feishu` `whitelist-save`（网页改动：读飞书 → 改该行 → 整表写回 A:K → 按飞书重建库）、`sync-whitelist`（手动：读飞书 → 重建库 → 只写 K 列；cron：只读飞书重建库，不写飞书）、`whitelist-list`（只查库）。飞书 0 条有效行而库里有规则 → 拒绝同步（防误清空）。纯解析 `_shared/whitelist-sheet.ts`（单测 `whitelist-sheet.test.ts`）。每晚 23:00 `feishu-sync-cron` 第 ⑤ 步读一次，早于 23:30 快照。
- 页面：归因管理 → 「人工白名单」TAB（`WhitelistPanel`）。
- 绩效配置表同日迁到同一表格（sheet「绩效配置表」，id 2aLKCI，由旧 wiki 表格逐格复制）；`perfSpreadsheetToken()` 默认改为新表格，secret `FEISHU_PERF_SPREADSHEET_TOKEN` 若仍是旧表格 token 会被忽略。

## 未归因自有素材 / 手动授权表（2026-12-01，1201.427，变更）
- 桶 `OWN`（未归因自有素材）：没归到任何同事、且账号在 `co_own_accounts`（主号/小号/渠道号，按 站点+昵称/用户名）的行；原先算 UNMATCHED。剪辑表登记了 VID 的自有账号素材照旧归剪辑（延续）。汇总 `summary.own`；`unmatched_trend` 同时剔除自有账号（旧快照也生效）。
- 只发样没回收素材（1201.439，**撤回 1201.435 的排除，改为单列**）：`attribution-sync-creators` 按「同一 BD + 站点 + 同行出现的昵称/用户名」并查集判定该 BD 是否回收过该达人 VID；`resolveOwnership` 照常判归属，最终归属 BD 没回收过 → `evidence.ownerRecovered=false`；引擎按建联归属命中这类达人记 match_type **REGISTRY_NOVID**（仍归该 BD）。归因结果页环形图「达人归因（无素材）」、同事表「无素材」列、右侧「无素材达人」明细（attribution-upload `novid_creators`）。下次同步达人登记 + 重算后出数。
- 自有账号不按达人维度归因（1201.434，变更），且自有账号素材的 VID 只认剪辑登记、BD 登记不算（1201.436）：`attributeRows` 里账号在 co_own_accounts 的行，Pass 2 直接进 OWN（不查人工别名 / 建联归属 / VID 推断别名），也不参与别名投票；VID 登记（剪辑）与白名单照常优先。`feishu-read-editors` 解析发布账号表时跳过公式行、站点代码表头行、「未注册」，站点按 normalizeSiteCode 规范（PH本土 → PHL）。
- 「手动授权」sheet（`_shared/authOnly.ts` `AUTH_ONLY_STAFF`）只供执行授权：归因上下文、达人登记同步、发样统计、素材成效 BD VID、白名单同事下拉都跳过它。
- 达人出单「归属同事」与归因同口径（1201.433）：`src/lib/attribution-owner.server.ts` `attributeOwners` 对 co_query2 结果直接调用 `attributeRows`；上下文只取本次涉及的 VID/名字（RPC `attr_ctx_for_keys`，migration 20261201200000；未建时回退分批 .in()）+ 白名单 / 交接 / 站点权限 / 人工判定 / 自有账号；昵称判不出再按用户名判一次。没归到人的官号仍显示「官号」。
- 归因结果类别：VID 直接（match VID / ALIAS_VID / MANUAL）· 达人（REGISTRY / ALIAS_MANUAL）· 达人（无素材，REGISTRY_NOVID）· 未归因达人（UNMATCHED，= 未建联达人）· 未归因自有素材（OWN）· 商品卡（PRODUCT_CARD）· 图片/直播（OTHER，含认不出的创意类型）。1201.444 起环形图把原「非达人素材」拆成商品卡、图片/直播两块。
- 创意类型与瀑布（1201.444，**变更**，负责人 2026-12-01 口径）：新增 `image`（图片 / Images；原先算 other 直接进 OTHER）；视频 / 图片 / 直播都先过 VID 强匹配（原先直播不走 VID），再走昵称/用户名；都没命中 → 图片/直播进 OTHER（自有账号的图片也是 OTHER，不进 OWN），视频按自有账号进 OWN、否则 UNMATCHED。白名单全部剔除 / 「任何人」同理。
- 无素材判定看「当前归属 BD 本人」（1201.444，变更）：站点交接后归属落到新 BD 时，按新 BD 对该达人（站点 + 昵称/用户名）有没有登记过 VID（`ctx.creatorRecovered` = 达人×BD 最早 VID 登记日期；**1202.447 起只看截至该行所属月份月末**，之后的回收不改以前月份，重算也不变；回收日期 = 登记日期，没填用 B 列发样日期但不早于 VID 发布日（VID 高 32 位），都没有用发布日，仍没有不算回收（1202.449，`recoveryDate`）；1201.446 起与同步端同口径：同一 BD + 站点下同一行的昵称与用户名连成同一达人，任一行有 VID 即算回收，昵称、用户名都认）判 REGISTRY_NOVID；原先交接后一律不判无素材。

## 保护期 = 90 自然天（2026-09-16 起全系统统一）

- 常量与日期工具**只有一份实现**：`_shared/attribution.ts` 的 `PROTECTION_DAYS = 90` / `addDaysISO` / `diffDays`，
  `_shared/stages.ts` 原样再导出。归因引擎（`resolveOwnership`）与 V3 区间层（`buildStagesForCreator`）同口径。
- 窗口半开 `[ownerLast, ownerLast+90)`：异 BD 动作落在窗口内 = 抢注无效（归属不变 + `PROTECTION_GRAB` 审查项），
  距 owner 最近一次有效动作**满 90 天**才转移。从新动作日 D 往回看即 `[D-90, D)`，两种说法等价。
- 改动前是「3 个自然月」（`addMonthsISO`），实际长度在 89–92 天之间漂：`2/1 → 5/1` 只有 89 天却算满 3 个月，
  `1/10 → 4/10` 正好 90 天。改成自然天后边界唯一，与月份长度无关。
- SQL 侧从未实现过保护期（只把 `creator_ownership` 当查找表用），所以这次只改了 TS 一处。
- **一致性校验**：`attribution_protection_owner_90d(站点, 天数)` 是一份**独立的 SQL 第二实现**，
  视图 `attribution_protection_check_90d` 把它与引擎落库的 `creator_ownership` 对账，正常应该零差异。
  阶段 3.2（发样/回收双事件）落地时必须同步改这个函数，否则会开始报假差异。

## 「发布时间」只有视频/图片类型才有

直播与商品卡片的广告行本身没有「发布时间 / Time posted」，这不是数据缺失。相关口径：

- `attribution_needs_posted_at(creative_type)`：排除 `product_card` / `live`（中英文写法都认），其余都算「应该有发布时间」；
- `attribution_posted_at_gap` 视图据此重建：`missing_gmv_pct` 的分母是「应该有发布时间」的金额，
  直播/商品卡单列在 `no_posted_at_by_design_usd`，另有 `pending_gmv_usd` = 应该有发布时间却为空**且**没被 VID 强归因命中的金额，
  这才是阶段 3.1 之后真正会进 PENDING 的部分；
- 因此阶段 3.1 的「`posted_at` 改必填」指的是**表头必须有这一列**，不是每行都必须有值 —— 直播/商品卡行为空是正常的。

## 联盟达人外联（TikTok Shop Open API，2026-11-05 起，P0 阶段）

与上面所有 TikTok **Business API** 线路（授权 / GMV Max / 归因）是不同 API、不同凭据，代码完全隔离：
- 客户端 `_shared/tts.ts`：Host `open-api.tiktokglobalshop.com`，`app_key`+`timestamp`+HMAC-SHA256 `sign`（app_secret 包裹 path+排序参数+body），header `x-tts-access-token`，query `shop_cipher`；≈3 QPS 串行限速，429/`36009002` 退避；写操作超时不重试。token 走 `auth.tiktok-shops.com/api/v2/token/{get,refresh}`（access 7 天）。
  **本线路不使用 `gmv-max-sync` 的 `ttGet`**（AGENTS.md 那条约定针对 Business API；交接文档明确要求独立实现）。
- 表 `tts_shops`：店铺授权（shop_cipher / token / 到期 / scope / 联系方式），RLS 开、无 policy，仅 service role 读写。
- Edge Function `tts-p0-probe`（管理员）：P0 实测工具，`exchange/shops/refresh/read/write/raw`。
- Edge Function `outreach-sample-review`（「达人建联」权限；批样 1222.727 起一般用户只限自己负责的站点 = `staff_site_permissions` 当天在任且账号名 = 同事名，站长 / 管理员全部；1215.629）：申样审核「批样通过」——逐条调 Review a Sample Application（闸门只放行 APPROVE）→ 通过的按 `_shared/sampleRegister.ts` 写进「建联-自动」末行（1215.630：A 负责同事 = 自动、备注 = 网页批样 · 操作人）（第 2 行表头定位列，预留行用完补行并平移复制公式；飞书失败不回滚批样）。`tts-export kind=samples` 另返回归因 BD（creator_ownership）、最近互动、站点（应用代号）。
- 每日申样快过期飞书（1216.634）：pg_cron `sample-digest`（新加坡 08:40）→ 路由 `sample-digest-cron` → 逐店 `tts-export kind=samples lite=true`（定时身份可调，只读、不逐达人调接口）→ `src/lib/sampleRules.ts` 默认规则判「推荐批准」+ 截止 ≤48 小时 → FEISHU_BOT_WEBHOOK。判定逻辑页面与定时任务共用 `sampleRules.ts`。
- Edge Function `tts-export`（管理员，只读）：店铺固定内容分片导出 `kind=orders|finance|products|affiliate`，前端 `src/lib/ttsExport.ts` 循环 `next_cursor` 并生成与卖家后台同列名的 CSV/xlsx；页面 `/tts-export`。
- 达人标签（1214.616，接管 360）：表 `creator_360`（360 导出精简导入，主键 站点+用户名）、`creator_tags`（BD 群发标签）；RPC `creator_tag_snapshot(site)` 出整站快照 `{c:{用户名:[当前归属(creator_ownership HANDLE), 360负责人, [标签]]}}`；Edge Function `creator-tags`（me/plugin_login/snapshot/tag_add/tag_remove/import_360/relay_sync）。插件白天只连 Cloudflare Worker `kol-relay`（`cloudflare/kol-relay`：KV 存每站点快照、D1 `tag_ops` 存标签改动；新加坡 07:40 调 relay_sync + snapshot），登录直连 plugin_login 换 HMAC token（KOL_RELAY_SIGN_KEY），不向 Cloudflare 导出密码。
- 插件群发记录（1214.619）：插件登录后每条群发结果 → Worker `kol-relay` `/touch`（D1 `touches`）→ 每天 07:40 relay_sync → `outreach_touches`（kind=plugin_bulk）。发送成功存话术全文，跳过/失败存原因。站点冷却天数（1230.853）：`outreach_settings.cooldown_sites`（{VN:7}），随 snapshot 的 `cd` 字段经中转下发插件，每天 07:40 换新；`outreach-precheck` 仍用全局 `cooldown_days`（目前没有调用方）。
- 达人筛选 / 任务包（1230.854）：FastMoss 表 → `fm_regions` / `fm_creators` → Edge Function `outreach-packages` 生成 `outreach_packages` / `outreach_package_items`，经签名推到 Worker `kol-relay`（D1 `pkgs`）→ 插件领取发送，结果走 `/touch`（带 pkg）；打开页面时才向 Worker 取进度，无定时任务。见 `docs/OUTREACH_PACKAGES.md`
- 达人外联 A 线（规则 `docs/CREATOR_OWNERSHIP_RULES.md` v1.2）：表 `outreach_settings` / `outreach_touches`（触达，一条消息一行）/ `outreach_creator_events`（回复、申样批准、发样、回收、外部建联）/ `outreach_conflicts` / `outreach_creator_state`（归属快照）；纯计算 `_shared/ownership.ts`（冷却、保护期、认领、冲突、标签），DB 读写 `_shared/outreach.ts`；Edge Function `outreach-precheck`（发送前预检）、`outreach-touch`（触达回传，插件与系统共用）。与 GMV 归因的 `creator_registry` / `creator_ownership` 互不读写。
- 所有 TTS 调用经 `_shared/tts.ts` 的 `ttsAccessCheck` 只读闸门（写接口仅放行：定向计划新建/修改、达人私信、商品图片上传、新建商品**且 body.save_mode 必须为 AS_DRAFT**、改库存 Update Inventory **且必须 INCREMENTAL、不得 unlink 仓库**、全球商品改库存）。`ttsCall` 支持 `form`（multipart，不参与签名）。
- 商品上架（2026-11-17 起）：Edge Function `tts-listing`（管理员）`shops/prepare/find_products/product/replicated`（只读，给 Excel 方案自动取商品/SKU ID 与详情）+ `upload_image/create_draft`，只建草稿，人工在 Seller Center 发布。本地工具链 `tools/tts-listing/`（Python，Claude / Codex 共用，说明见其 `SKILL.md`）：定价表 → `prices.json`，商品表导出 → `refs.json`，图片包 → 压缩图 → 火山引擎 TOS 公网 URL，listing spec（执行者写标题/描述/变体）→ Seller Center 批量上传 Excel（直接改模板 XML，保留下拉与校验）或 `tts-listing` 草稿。所需权限包：Product Basic + Product Modify。
- **多应用（2026-11-23 起）**：外部应用审核难，改为每个店铺主体各开一个「商家自用」应用。表 `tts_apps`（code / name / app_key / app_secret / service_id，RLS 开、无 policy，仅 service role；app_secret 只写不回读）。预置 `sea`（原东南亚应用，PH/TH 等已有店铺归它）/ `mx-ar` / `mx-ne` / `mx-sj` / `jp`。`tts_shops.app_code`（NOT NULL、无默认值、外键 tts_apps）记录店铺由哪个应用授权，另有 `last_refresh_at` / `last_refresh_error`。
  - **不设默认应用**（负责人 2026-11-23）：任何应用（含 sea）都必须在设置页填齐 App Key / Secret / Service ID，不读 Supabase secrets（`TTS_APP_KEY` / `TTS_APP_SECRET` / `TTS_SERVICE_ID` 已不再使用）；没填、店铺没关联应用一律报错，不回落。
  - 签名：`ttsCall` 可传 `app`；不传时按 `access_token` 反查 `tts_shops.app_code`（isolate 内缓存），所以 tts-export / tts-listing / sea-inventory / outreach 调用点不变。`ttsExchangeCode` / `ttsRefreshToken` 必须传应用。
  - 回调：`/oauth/tts/callback/<code>`（路由文件 `oauth.tts.callback_.$app.tsx`，共用组件 `src/components/settings/TtsCallback.tsx`），按路径里的 code 选凭据换 token；重定向链接与应用一一对应。旧地址 `/oauth/tts/callback` 不带应用，只提示、不换 token。
  - `tts-p0-probe` 新 action：`apps` / `save_app` / `refresh_due`；`auth_url` / `exchange` 必须带 `app`。设置页「TTS授权」管理应用与授权。
  - token 自动刷新：pg_cron `tts-token-refresh`（`17 21 * * *` = 北京 05:17）→ `/api/public/hooks/tts-token-cron` → `tts-p0-probe` `refresh_due`（cron 身份只放行此 action），刷新 access 48h 内到期的授权，同应用同 refresh_token 只刷一次；有失败才发 `FEISHU_BOT_WEBHOOK`。
- Secrets：无（应用凭据在 `tts_apps` 表）。
- **定向计划 / 对话分析 / 重点达人（1223.744，只读）**：Edge Function `outreach-hub` 每天分步同步计划、联盟订单、达人聊天 → 表 `tc_plans` / `tc_plan_products` / `tc_plan_creators` / `aff_order_lines` / `aff_order_days` / `im_convs` / `im_messages` / `im_texts`（进度 `outreach_hub_shops`，提醒 `key_creator_reminders`，设置在 `outreach_settings` 的 `key_creator` / `tc_plan`），留 180 天；汇总全在库内 `oh_*` 函数。口径见 `docs/OUTREACH_HUB.md`。佣金默认范围存 `outreach_settings.tc_comm`（1223.751）。
- 规划与业务规则：`docs/OUTREACH_HANDOFF.md`；P0 进度：`docs/OUTREACH_P0.md`。

## SEA 库存监控（2026-11-17 起，页面 `/sea-inventory`，tab key `sea-inventory`）

- 纯函数 `_shared/sea-inventory.ts`（单测 `sea-inventory.test.ts`）：海外仓「可分配 = 仓库可用 − 每 SKU 预留 5」。**最少改动分配**（2026-11-18 起，取代原「整组按销量比例重分」）：listing 全部 ≥ 预警天数（`min_days`）且 ≥ `min_qty` 件 → 不动；低于的补到 `target_days` 天销量（无销量补到 `zero_sale_qty`），来源依次 ① 仓库未分配 ② 可售天数最多的 listing 调出且对方保持 ≥ 目标天数 ③ 对方高于预警天数的部分、且调后对方天数仍高于被补方；多个低预警 listing 每次给天数最低的补 1 件（库存不足时拉平）；优先从已调出过的 listing 继续调以减少改动条数；组合款某单品凑不齐时回滚已调的；超卖时从天数最多的逐件减；只输出数量有变化的。**国内仓不绑定、不设库存、只预警**（2026-11-19）：同步过的店铺里没有绑定到任何海外仓（不论状态）的 TikTok 仓库都算国内仓，可售 < `cn_min_days` 的列入预警，建议补到 `cn_target_days` 天销量，计划项不可勾选、`execute` 只执行 kind=overseas；页面「仓库与库存」不显示国内仓；新仓（onboarding）为未挂新仓的 listing 生成虚拟槽位（首次设置到目标天数，INCREMENTAL 自动建关联）。listing 商家 SKU 与仓库 SKU **完全一致**才算同一实物，可人工覆盖。**无销量的 listing**：只在「线上 0 件且仓库未分配 > `zero_sale_min_free`（默认 10）」时提示补到 `zero_sale_qty`；不从其他 listing 调（2026-11-28）。**超卖风险全部提示**（飞书单列、卡片头变红、网页红卡）：① 仓库实际库存 0、线上还有货 → 用到该单品的 listing 调到 0；② 仓库可分配 ÷ 全部 listing 日销 < `short_wh_days`（5）天且有 listing 线上 > `short_online_days`（6）天；③ 仓库没有该 SKU 但线上有货（找不到清单）。售后单编码（商家 SKU 全 0：`AR000`、`000`，`isAfterSaleSku`）不参与任何预警 / 调整 / 找不到清单（2026-11-29）。**「线上合计 > 仓库可分配」不算超卖、不调减**（多个 listing 共用同一批货，负责人 2026-11-28），取代此前「超卖时从天数最多的逐件减」。「仓库里找不到」的组带出 TikTok 当前可售合计（> 0 = 超卖风险）、listing 明细、组合缺的单品、编码相近的仓库 SKU（`skuCore`：去 M- 前缀 / +B数字 包装后缀 / AR 前缀后相同，如 MY 仓 `M-AR101-A+B4` ↔ listing `AR101-A`），页面「采用」即批量写 `wh_sku_override`（`set_override` 支持 items[] 且映射表无此行时新增）；不自动映射，需人工确认是同一件货。
- **一键改库存总开关**：Supabase secret `SEA_INV_EXEC_ENABLED=true` 才放行 `execute`，页面也只在开启时显示「确认执行」；初期（2026-11-18 起）只出建议，页面「导出调整清单」(xlsx) 由人工修改，飞书卡片同样提示人工修改。
- **销量**：`sea_inv_sales_daily`（店铺 × SKU ID × TikTok 仓库 × 店铺本地日期 的件数，保留 60 天）。`sync_shop` 订单阶段按本地自然日逐日拉 Get Order List（`create_time_ge/lt` 一天），拉完一天就整天覆盖；首次初始化拉 60 天，之后只拉 `sales_synced_day − 2` 天到今天（补取消/延迟入单）；然后按「昨天往前 window_days 个完整日」（不含今天）汇总回填 `sea_inv_slots.sold`。时区：PH/MY/SG +8、TH/VN/ID +7。
- Edge Function `sea-inventory`：overview / save_settings / save_warehouse / shop_warehouses（读 TikTok 仓库列表需 Logistics Basic；缺权限 105005 时兜底从在售商品汇总 warehouse_id + SKU 数 + 库存合计 + 示例 SKU）/ import_stock / sync_warehouse / sync_shop（Search Products 202502 ACTIVATE → 槽位；Get Order List 近 N 天，一个 line_item = 一件，取消不计，分片续跑 cursor）/ refresh_map / set_override / map_list / stock_list / build_plan（店铺同步失败或 > 14h、海外仓库存 > stock_max_age_hours 的不参与，写入 data_warnings）/ plan_get / plan_update / execute（confirm=EXECUTE；先 Inventory Search 读实时库存，海外仓扣掉计划后已卖件数；目标 0 不执行；Update Inventory INCREMENTAL；逐条记 OK/FAILED/SKIPPED；计划 > 14h 拒绝执行）/ build_message（飞书卡片，table 组件 + 纯文本兜底）。cron 身份只放行 overview/sync_*/refresh_map/build_plan/build_message，**cron 永远不能执行改库存**。
- **「链接库存」TAB（1227.829）**：服务端路由 `/api/public/hooks/sku-stock` {q, mode}（权限 `sea-inventory`，只读、不写库、无定时）。链接清单读 `sku_catalog`（在售，每晚 23:00 更新）→ 当场调 Inventory Search 取各店库存 → 按 国家 × 仓库 归列：国内直发仓合为一列，其余仓名 + 地址相同算同一个仓（PH 与 PH2 的 ARTPHRO.PH 仓库 ID 不同、地址相同）。实物库存取 `sea_inv_wh_stock`，经 `sea_inv_warehouses.links` 对应。没有授权的站点写在 `KNOWN_NO_AUTH`（PHL），页面标「未授权」。匹配规则 `src/lib/sku-stock.ts`（有单测）。
- 服务端路由 `/api/public/hooks/sea-inventory-cron`：pg_cron `sea-inventory-day`（`10 1 * * *` 北京 09:10）/ `sea-inventory-night`（`10 13 * * *` 北京 21:10，额外刷新映射表）；没有任何仓库绑定店铺时跳过不发；发送到 `SEA_INV_FEISHU_WEBHOOK`，未配置用 `FEISHU_BOT_WEBHOOK`；任务失败发红色卡片。页面「发送到飞书」带口令调同一路由 `{manual:true, plan_id}`。
- 表：`sea_inv_settings`（单行参数）、`sea_inv_warehouses`（实体仓 + links=[{shop_id,tts_warehouse_id}] + 库存同步状态）、`sea_inv_wh_stock`、`sea_inv_shop_sync`、`sea_inv_slots`（店铺×SKU×TikTok 仓）、`sea_inv_sku_map`（映射表 + 覆盖 + 变化记录）、`sea_inv_plans`、`sea_inv_plan_items`。RLS 仅 service role。
- 仓库库存来源只有两种（2026-11-19 负责人：去掉 RPA / 云盘）：千易 / 顶妙 `sync_warehouse` API；其他仓页面「上传覆盖库存」：
  - **千易**（MY `ARTPHRO-MY` / PH `ARTPHRO.PH`，`_shared/wh-providers.ts`）：`POST https://asia.qianyierp.com/api/v1/inventory` form-data，serviceType `QUERY_SIMPLE_LIST_INVENTORY_V2`，sign=md5(appId=…bizParam=…serviceType=…timestamp=…+appSecret)；`provider_ref`=千易仓库名称，取 `available`。2026-11-18 实测通过。
  - **顶妙WMS / TOPWMS**（TH1）：`POST https://gogo.topwms.com/api/open/erp/goods_sku_warehouse/search_page`，header AppKey + Signature=md5(md5(body)+appSecret)，body 带 requestTimestamp（`source` 可不传，传错报错），cursor 翻页（`data.total` 恒为 0），`provider_ref`=warehouseId `147`，取 `availableStockNum`。2026-11-18 实测通过（124 个 SKU）。
  - **页面上传覆盖库存**（每个海外仓卡片一个按钮，`src/lib/stockUpload.ts` 浏览器解析）：支持 BigSeller / 顶妙 TOPWMS / 千易导出，只取文件「仓库」列属于本仓的行（匹配 `file_config.warehouse_value` → `provider_ref` → 仓库名；文件里的仓库不是本仓则拒绝导入），整仓覆盖；BigSeller 文件名时间戳作为库存时间（`import_stock.as_of`）。各仓文件仓库名：QY-MY `ARTPHRO-MY`、QY-PH `ARTPHRO.PH`、DM-TH1 `GOGO云仓`、BS-VN `artphro -vn`、TH-NEW `AR thailand 泰国`（BigSeller）。
  - **临时组合款按单品分配**（2026-11-18 负责人：AR108+B4 这类临时组合也要分配）：BigSeller 组合 SKU 的库存是由单品推算的（如 AR108+ B4 = min(AR108 363, B4 269)），**导入时不收组合 SKU 行**；生成计划时 listing 商家 SKU 若在仓库没有同名实物，就按「+」拆成单品（去空格、去「(组合)」后缀，同名两件计 ×2，支持 *n），全部单品有库存则与这些单品的单品 listing 组成「单品簇」，`planCluster` 分配：无销量保底 → 组合按「日销×用量」占比取各单品份额、取最小 → 单品 listing 分剩余 → 只被组合用到的单品（如包装 B4）剩余逐件补给可售天数最短的组合；每个单品消耗合计 ≤ 可分配，不超卖。仓库有同名预组装实物且「可用 − 预留」> 0 时只按实物分配（不叠加单品）；预组装件可分配为 0（预留不自动突破）时**直接用单品组套**（ERP 没有该组合映射会在发货时报错，由同事处理；负责人 2026-11-18）；单品凑不齐则只按实物（压到 0 并提示）。单品缺货的组合款不调整并列出缺哪个。BigSeller TH 新仓与 VN 是两个不同账号，分别导出上传。
  - 2026-11-18 对账：千易 MY API 与导出逐 SKU 一致（2992）；PH 8 个 SKU 差 1–2 件（API 更低，导出更早，合计 38335 vs 38344）；API 多出的 SKU 均为 0 库存；顶妙 API 与导出逐 SKU 一致（124 SKU / 575）。
  - 接口返回 0 个 SKU 时不覆盖。Secrets：`QIANYI_ACCESS_ID`/`QIANYI_SECRET_KEY`、`DINGMIAO_BASE_URL`/`DINGMIAO_APP_KEY`/`DINGMIAO_APP_SECRET`（`DINGMIAO_SOURCE` 可选）。


## 运行环境（Lovable Cloud，2026-11-23 Lovable 回复记录，仅供参考）

- 数据库：Lovable Cloud 托管 Supabase `ifwyjsdvptbfuqhonnzd`，ap-southeast-1（新加坡），Postgres 17.6，约 2.5 GB（数据盘 40%），实例 Tiny。2026-11-25 后台：Database storage 3.49 GB of 8 GB（pg_database_size 3.34GB）。负责人决定不迁移自有 Supabase（免费版 500MB 放不下，不开 Pro）。
- 导出：More → Database → Manage → Settings → Export project data（pg_dump custom-format `.backup`，≤5 GB，24h 一次；不含 secrets、Storage 文件、Edge Function 代码，pg_cron 不保证）。
- 改接外部 Supabase：Settings → General → External Supabase；不自动迁移数据，**单向不可回 Cloud**；前端与 `ads-auth.lovable.app` 不变。
- Edge Function secrets（19 个，名字）：ADMIN_PASSCODE、DINGMIAO_APP_KEY、DINGMIAO_APP_SECRET、DINGMIAO_BASE_URL、ECO_PASSWORD、ECO_USERNAME、FEISHU_APP_ID、FEISHU_APP_SECRET、FEISHU_BOT_WEBHOOK、FEISHU_EDITOR_SPREADSHEET_TOKEN、FEISHU_SKU_SPREADSHEET_TOKEN、FEISHU_SPREADSHEET_TOKEN、LOVABLE_API_KEY（系统托管）、QIANYI_ACCESS_ID、QIANYI_SECRET_KEY、TIKTOK_APP_ID、TIKTOK_APP_SECRET、TIKTOK_BC_ACCESS_TOKEN、TIKTOK_BC_ID。
- 部署核验脚本：`tools/check-deploy.sh`（无权限探测，不读写数据）。


### gmv_max_import_logs（2026-11-24，migration 20261124120000）
GMV Max 导入记录，逐商品一行：batch_id / kind(excel|single|copy) / source / operator / advertiser_id / bc_id / campaign_name / source_campaign_id / new_campaign_id / group_status / group_note / item_group_id / status(成功|失败|组成功商品未纳入) / reason。RLS 开启无策略，仅服务端路由 service role 读写。

### AI 只读查询通道（2026-11-24，migration 20261124150000 + 20261124160000）
- 调用：`POST {SUPABASE_URL}/rest/v1/rpc/ai_db_query`，body `{q, max_rows?}`，`apikey` = 公开 publishable key，请求头 `x-ai-db-key` = 「AI只读」账号口令（Claude 云环境代理注入）。直接查当前数据库，不依赖网站发布。新表补授：`rpc/ai_db_refresh_grants`。
- 鉴权：`ai_key_ok()`（SECURITY DEFINER）读 PostgREST 的 `request.headers`，sha256 = `app_accounts` 中 name=「AI只读」、非管理员、启用中账号的 `passcode_hash`；停用/删除该账号即撤销。**这是 AGENTS.md「经 verifyPasscode 鉴权」的例外**（不经 Edge Function）。
- TikTok Shop 只读接口（1206.581）：`POST functions/v1/tts-p0-probe` body `{action:"ai_get", shop_id, path, query?}`，同一 `x-ai-db-key` 口令（函数内 sha256 比对同一账号），只放行 GET（POST 仅 `/customer_service/{版本}/sessions/search`，1206.584 负责人同意），path 限 raw 白名单前缀，返回不含 token；不需管理员口令。
- 执行身份：`ai_db_query` 由角色 `ai_reader` 拥有（SECURITY DEFINER），anon 不是 ai_reader 成员；`set transaction read only`，结果 jsonb 最多 2000 行，不限时（负责人确认）。
- `ai_reader`：按列授 SELECT，列名匹配 token/secret/passcode/password/cookie/credential/api_key/app_key/device_id 的不授；开 RLS 的表加 `ai_reader_select` 只读策略（首次执行：834 列授权、61 条策略、10 列屏蔽）。
- 本地 PG16 实测：正确口令可读；错/空口令、敏感列、关闭只读、借 SECURITY DEFINER 函数删数据、CTE 写均被拒；anon 直接读表与调 ai_key_ok 被拒。
- 第一版「网站服务端路由 /api/public/hooks/ai-db-read」已删除（需发布才生效，不符合「核验后台最新版本」）。

### TikTok Shop 订单/财务每日入库（2026-11-25，migration 20261125120000；规则见 docs/AUTO_DATA_PLAN.md）
- pg_cron `tts-daily-sync`（每天新加坡 06:40 / 06:52（UTC `40,52 22 * * *`））→ `/api/public/hooks/tts-sync-cron`（x-cron-key；管理员可带口令手动触发，body `{shop_ids?, parts?}`）→ 逐店逐部分循环调 `tts-export` `kind=sync part=orders|finance`（cron 只放行 sync），单轮 8 分钟，未完成的从 `tts_sync_state.cursor` 下轮续跑。
- 范围：`tts_shops.daily_sync = true`（1222.737 起 PH/TH/VN/MY/SG/JP/PH2/US/MX-AR）。首次从 2026-08-01（店铺本地 0 点）回填。
- 订单：`/order/202309/orders/search` 按 `update_time` 增量（往回重叠 2 小时），附 Search Returns 退货汇总，原文 upsert `tts_orders`。结算：`/finance/202309/statements` 按 `statement_time`（重叠 2 天）upsert `tts_finance_statements`；交易明细未入库的结算单逐张拉 `/finance/202501/statements/{id}/statement_transactions` upsert `tts_finance_tx`，完成后标 `tx_synced_at`。
- 订单入库按**黑名单**瘦身（1126.314 起加严，`slimOrder`：TOP_DROP 直接去掉；商品行与订单级相同的字段、顶层默认值、false 只在相等时去掉——读原文时字段缺省即取订单级/默认值）；`checkSlim` 每单校验新字段（照存并提示）/ 缺字段 / 瘦身前后导出行一致，不一致改存完整原文（去个人信息）。存量由 migration 20261126160000 一次性回刷。
- 原文去空值/0 存 jsonb；每轮订单同步先刷新仓库 ID→名称，存 `tts_sync_state`（kind=`warehouses`，cursor 为映射）；**订单原文入库前剔除买家个人信息**（`stripBuyerPii`：去 buyer_email、user_id，收件地址只留 postal_code/region_code/district_info）；口径映射在汇总计算层。未登记且非 0 的字段（结算分项、订单 payment / line_item 金额字段）记入 `tts_sync_state.unknown_fields`，首次出现时路由发飞书；有报错也发飞书。
- 店铺数据导出记录（1203.525）：页面生成的文件下载到本机的同时存本浏览器 IndexedDB（库 `tts-export-history`），列表在页面下方，保留 24 小时；过期在打开该页时删除（打开即清 + 打开期间每 10 分钟）。不经服务器（1203.523 的服务器方案已撤回，migration 未执行已删）。

### 营收利润表（原 TK 财务订单面板）（1223.740，migration 20261223040000；专题 docs/FIN_PANEL.md）
- `tts_orders` + `tts_finance_tx` → pg_cron `fin-panel-refresh`（07:30–07:49）→ `fin_month_facts`（站点 × 订单创建月 JSON）+ `fin_day_facts`（站点 × 日，只留近 35 天）→ 服务端路由 `hooks/fin-panel`（现读飞书配置）→ `src/lib/fin-panel/compute.ts` → 页面 `/fin-report`。
- 同一次重算另写 `prod_day`（站点 × 下单日 × listing × SKU，保留 24 个月）→ `prod_day_read` → `hooks/prod-report` → `src/lib/prod-report.ts` → 页面 `/prod-report`，见 `docs/PRODUCT_REPORT.md`。
- 飞书回写 `src/lib/fin-panel.server.ts`：`fin_settings.writeback_enabled` 默认 false，关闭时一律拒绝；店铺开关 `fin_shops.enabled`。

### 营收利润表合并（0102.876）
- `/fin-report` 默认「全部」：TK `fin-panel` + SP `sp-fin` 各自算完 → `src/lib/fin-merge.ts` 在浏览器合成 期间 · 平台 · 站点 一张表；两边的表和计算不变。

### Shopee 开放平台（0102.877，migration 20270102160000；专题 docs/SHOPEE_API.md）
- 设置 → Shopee授权 → `hooks/shopee`（仅管理员）→ `shopee_app` / `shopee_shops`；授权跳回 `/oauth/shopee/callback`；pg_cron `shopee-daily`（新加坡 04:42 / 04:52）→ 刷新令牌 + `shopee_ad_days`。订单、结算、到账（0102.886，migration 20270102190000）：`shopee_jobs` 任务段 → `hooks/shopee-sync-cron`（pg_cron `shopee-sync` 04:44–04:58、`shopee-backfill` 10:00–17:59 读完注销）→ `shopee_orders` / `shopee_payouts` / `shopee_bills`；只读 `shopee_shops.sync`（启用）的店。数据还没进营收利润表。

### Shopee 概览原型（1230.850）
- `/sp-overview`：示例数据（`src/lib/sp-api-demo.ts` 固定种子生成），给 Shopee Open Platform Go Live 申请截图；不读库、不调接口。接口接入后改读 sp-fin 标准行。

### SP 营收利润表（1229.845，migration 20261229020000；专题 docs/SP_FIN.md）
- 浏览器解析 Shopee 财务表 / 订单表 → `hooks/sp-fin`（暂存 → 核对 → 整批生效）→ `sp_batches` + `sp_income_lines` / `sp_adjustments` / `sp_order_lines` → `sp_order_facts`（站点 × 创建月 JSON）→ `sp_panel()` → `src/lib/sp-fin/compute.ts` → `/fin-report` 左上切 SP。
- 表只允许 service_role 读写；读要「营收利润表」权限，其余动作仅管理员。不存买家信息，不写飞书。

### 刻字订单客服跟进（2026-12-05，migration 20261205120000，1205.558）
- pg_cron `engrave-followup`（1213.608 停用；1215.624 恢复为 UTC `0 0,4,9 * * *` = 新加坡/北京 08:00/12:00/17:00，migration 20261215030000；原 07:50/12:50/16:50）→ `/api/public/hooks/engrave-followup-cron`（逻辑 `src/lib/engrave-followup.server.ts`，规则纯函数 `_shared/engrave.ts`）。`engrave_followup_settings.enabled=false` 时跳过；管理员可带口令手动跑，`dry_run` 只返回候选不写。
- 规则第 4 版（1215.628，负责人 12-15，**变更**）：刻字 ≥1 件且客户留言为空才登记，有留言不论件数都不登记（已登记的下一轮关「不符合规则」）。第 3 版（1205.571）：刻字件数 ≥ `min_engraved`(2)，或 刻字 ≥1 件且客户留言为空（`single_no_msg`）；`min_items`=1 不限整单件数。原规则：整单有效件数（去取消行、赠品）≥ 3 且至少 1 件刻字（卖家 SKU 按 + 拆分任一段 `-K`/`-2K` 结尾）→ 下单即登记；关闭 = 商家备注 `seller_note` 非空 / 飞书 O 列「已解决」/ 已发货（AWAITING_COLLECTION 起）/ 已取消 / 件数变化。客户留言只展示不作关闭依据。
- 取数：每店 `orders/search` ON_HOLD + AWAITING_SHIPMENT（近 `lookback_days`=14 天）；已登记单离开待发货后 `orders?ids=` 查最终状态。店铺串行、≥350ms 间隔、退避重试。不读 `tts_orders`。
- 存储：`engrave_followups`（每单一行，最小字段，不存备注原文；`region` 存站点代码（advertiser_countries，如 PH2），`engrave_skus` 自 1205.564 起存订单全部 SKU 文本），关闭满 30 天删除。飞书表 A–M 系统写（1205.564：去店铺列、「订单SKU」刻字段加粗标红排前、状态中文）、N「客服处理」/ O「客服记录」只读；同一订单更新同一行；表头每轮重写。
- 「客服处理」（N 列）下拉（1205.566）：已解决 / 已无刻字发货 / 已取消 → 关闭；沟通1次～沟通5次 → 只记录、继续跟进。每轮比对 N 列与 `cs_status`，变了就把发现时间写 `cs_changed_at` → 飞书「最近检查」（M 列，精度 = 检查间隔，不是实际编辑时刻）。
- 飞书表整表重排（1215.624，**变更**：原为按行号原位更新 + 末尾追加）：每轮读 A–O → 合并本轮变化 → 排序「订单状态=待发货」在前 → 刻字件数↓ → 总件数↓ → 首次登记↑（`compareSheetRows`）→ 覆盖 A2:O；N/O 写前再读一次、随订单号搬动；订单SKU 由文本还原加粗标红（`parseSkuText`）；「客服处理」下拉覆盖全部行；表上已有筛选按原条件、扩到最新行数删除重建（= 重新筛选），没有筛选不新建。已关闭行的订单状态停在关闭时，不再更新。
- **【2026-12-18 已作废：定时已清空、代码保留，见 `cloudflare/engrave-ask/README.md`】** 刻字单自动询问（1215.626，负责人 12-15 两步走的第 1 步，不接 AI；**变更**：12-10「客服接口禁止发送任何消息」只为这一句放行）：Cloudflare Worker `engrave-ask`（`cloudflare/engrave-ask`，D1 `engrave_ask`：cfg 令牌/话术缓存、ask 每单判定与去重、runlog）。每分钟查 `engrave_ask_settings.shop_ids`（默认 PH）近 10 分钟有更新的 ON_HOLD / AWAITING_SHIPMENT 单（24 小时内下单）→ `logic.js` 判定：刻字产品组全部在飞书「刻字询问话术」表（同表格 sheet `dQmac`；组键 = 产品号升序用 + 连接、去包装段，如 AR183-B-K+AR333-B-K+B4 → 183+333；刻字面 -2K=正反面，表里刻字面空 = 任意面）→ 客户留言、商家备注都空 → Create Conversation + 读消息（下单前 3 天至今客户没发过消息，BUYER_ENTER_FROM_* / 系统 / 机器人 / 客服不算）→ 「待发·只登记」或发送（话术表 B1=发送 且 Worker 变量 ALLOW_SEND=1 才发，每单最多 1 次；同组 >1 件用「多件话术」，一单多组合并）。结果追加到「刻字询问记录」（sheet `dQmad`）；有客户留言或商家备注的单只在 D1 去重、不写飞书（1215.627，负责人 12-15）。令牌：每天新加坡 07:45 调 `/api/public/hooks/engrave-ask-token`（头 `x-engrave-ask-key` = `engrave_ask_settings.ask_key`，migration 20261215050000）取各店 access_token + app_key/app_secret（签名需要），不含 refresh_token。
- 刻字询问查单（1217.674 **变更**）：原来不分状态查近 10 分钟所有更新、最多 3 页×50（D1 runlog 显示几乎每分钟都满 150，可能漏单），改为 ON_HOLD / AWAITING_SHIPMENT 分开查、每页 100、翻到底（变量 LIST_PAGES 默认 5 页/状态，超出记错误）。
- 未发货临期预警（1217.673，负责人 12-17，同一 Worker、不经 Lovable；1217.674 起每分钟处理 1 家店，进行中状态存 `cfg.late.cur`，最后一家完成后一次写飞书）：新加坡 LATE_AM（08:05）查令牌里各店 AWAITING_SHIPMENT，自动取消时间 = `cancel_order_sla_time` 与 `shipping_due_time` 较早者（都没有的单不估算、只计数），剩余 < 飞书「未发货临期预警」B1 小时（默认 30）列出，批次存 D1 `cfg.late`；LATE_PM（12:05）按订单号复查这批，仍未发货且 < B2（默认 26）做最后预警。每轮覆盖该 sheet（没有就自动新建）：D1 本次结果，第 4 行表头，第 5 行起按自动取消时间从早到晚。跑预警那一分钟不跑刻字询问；刻字询问只查 `ASK_SITES`（默认 PH）站点，令牌里多加的店只给预警用。失败每轮最多试 3 次，发 FEISHU_BOT_WEBHOOK 提醒。
- 告警：接口 / 飞书失败、距上次成功 > 16 小时 → `FEISHU_BOT_WEBHOOK`。

### Listing 评价监控 / 评论查看（2026-11-25，migration 20261126100000；计划 docs/LISTING_REVIEWS_PLAN.md）
- 页面 `/reviews`（tab key `reviews`）→ Edge Function `reviews`（verifyPasscode(req,'reviews')；step/reconcile 需管理员；cron 身份只放行 step / alert_scan）。
- 表：`review_daily`（站点×商品×日×来源 crawl/api 的 1–5 星条数 + api 出单量；d ≤ `review_shops.crawl_until` 用 crawl，之后用 api）、`review_texts`（只存有留言/回复的评价）、`review_products`（卖家 SKU、提示状态 below_4）、`review_shops`（抓取覆盖 + 同步游标）、`review_settings`（评价数门槛、提示分数）、`review_uploads`。RPC：`review_series` / `review_table` / `review_alert_scan` / `review_texts_upsert` / `review_products_fill_sku`。
- 每晚：pg_cron `reviews-nightly`（`35 16,17,18 * * *` = 北京 00:35/01:35/02:35）→ `/api/public/hooks/reviews-cron` → 循环 `reviews` step（每次 ≤ 约 100s，游标续跑）→ 全部完成后 `alert_scan`（新跌破门槛的合并发飞书 FEISHU_BOT_WEBHOOK）。
- 抓取表自动采集（1130.392）：`tools/review-crawler`（Node + playwright-core，跑在负责人 Windows 电脑）→ 紫鸟 WebDriver 模式打开店铺 → Seller Center 评价页内部接口（复用 webscraper 插件 `tiktok_core.js` / `tiktok_capture_hook.js` 页面内重放）→ 调 `reviews` 的 upload_begin/daily/titles/sku/texts/end（与网页上传同一入口，后端未改）。默认近 14 天，crawl_until 更早时自动补齐；采集不完整不入库。每站点每天结果写 `review_crawl_runs`（action `crawl_log`），页面「数据 → 紫鸟爬取记录」读 `crawl_runs`。
- 同步状态（1225.794）：每晚飞书同步写 `gmv_max_sync_state.feishu_nightly_sync`；归因管理页手动同步经 `/api/public/hooks/sync-status`（仅管理员）写 `manual_sync:<kind>`，页面取较新一次（`src/lib/sync-status.ts`）。
- 评论翻译（1224.768）：采集入库的 `content_zh` / `reply_zh` 为空；`tools/review-zh`（Claude / Codex 每周）经 `ai_db_query` 取待译、人工译、调 `reviews` 的 `zh_fill` 写回（`x-ai-db-key` 同一口令；只填空、原文须与库内一致），再追加飞书「总评论表」。
- 评论标记（1224.771）：`review_marks`（tags / shopify_file / merchant_sku，主键 = review_texts.review_id），由 `tools/review-zh marks` 从飞书「总评论表」单向同步；写入走 RPC `ai_review_marks_set`（SECURITY DEFINER + `ai_key_ok`，只写本表）。停写飞书后改为库为准。
- Judge.me 导出（1225.792）：`review_jm`（未导入过的 4～5★ 有文字评论，一条一行：待审 / ok / drop / exported，含英文、标题、回复、选图）+ `review_jm_files`（导出记录）。Claude 用 `tools/review-judgeme` 审核，经 RPC `ai_review_jm_fill` / `ai_review_jm_set`（`ai_key_ok`）写入；网页走服务端路由 `/api/public/hooks/review-judgeme`（summary / rows 需 `reviews` 权限，export / undo 限管理员）；出文件规则在 `src/lib/judgeme.ts`。导出、撤销同一事务改 `review_jm` 与 `review_marks.shopify_file`；1225.792 起 `shopify_file` 以库为准，`marks` 只补空值。商品清单实时读 `https://artphro.com/products.json`（公开，只含已发布商品）。
- 接口：Analytics 商品表现列表（选近 90 天有出单的商品）+ 商品表现详情（星级合计 + 逐日出单，整段比对后二分到天）；每周日补 Search Products 全部在售。

### 归因每晚快照驱动（1126.320 起）
- `attribution-cron` 自己算出「有 READY 批次的最近 3 个月」，**逐月**调 `attribution-upload` refresh（建分片）→ judge 循环 → finish；不再一次请求给多个月建分片（11-25 晚 08/09/10 因此超时卡死）。
- `attribution_runs_prune` 在快照完成时清掉该月已结束（READY/FAILED）快照的判定键与候选分片（migration 20261126150200 / 20261126180000）；这两张表只在计算过程中有数据。


### 达人出单日报（2026-11-27，migration 20261127200000_creator_orders.sql，1127.338）
- 页面 `/creator-orders`（tab key `creator-orders`，「达人管理」组，与达人建联同组）；接口 `/api/public/hooks/creator-orders`（query / refresh / settings，口令 + 本页权限，校验逻辑在 `src/lib/creator-orders.server.ts` checkCoPasscode，与 verifyPasscode 数据库路径一致）。
- 定时（1213.606）：pg_cron `creator-orders-step` → `/api/public/hooks/creator-orders-cron`（x-cron-key）。新加坡每天 06:00 一轮，按前天、昨天、今天取各日启用广告户，按户×天分片，取完再按站点补名。每 5 分钟从库检查进度，到 08:55 为止，仅新日期、有未完游标或历史回补到时才发 HTTP。服务端以新加坡自然日为准，UTC 午夜不重开，隔日从头开始。每步软预算 25 秒，游标存 `co_settings.sync_cursor / names_cursor / cycle_started_at`。1215.625（负责人 12-15 方案 A，试一周）：新任务 `creator-orders-midday`（新加坡 12:02–12:20、17:02–17:20 每分钟检查）跟在刻字跟进后只刷今天（不补监控站点当地日期），再补名；轮次 = 新加坡日期 + 时段 d/n/e（SQL `public.co_slot` 与路由 `coSlot` 一致）；`co_settings.step_lease_until` 6 分钟租约，同一时刻只一步在跑（早晨轮也受益）；历史回补只在早晨轮。各广告户今天及前两天 GMV Max 素材 × 商品（维度 `[campaign_id,item_group_id,item_id]`、无 stat_time_day、区间=当天，含 0 花费素材，口径同导出表）→ 覆盖写；再给近 3 天新 VID 调 TikTok Shop 视频列表（202605，昵称/类型）与 batch_performance（用户名）。Shop 调用只读 GET，签名在 server.ts 内（_shared/tts.ts 依赖 Deno 不能 import）。
- 表：`co_daily`（日期 × 广告户 × VID × SPU，ID bigint、金额整数分，只存非 0 行）、`co_vid`（VID → 用户名/昵称/账号类型/发布时间/open_id）、`co_avatar`（站点 × open_id → 头像地址，约 48 小时过期，1209.597）、`co_vid_status`（广告户 × VID → GMV Max 素材投放状态，每天同步覆盖，1209.598）、`co_pid_img`（站点 × PID → 主图缩略图/原图地址，页面按需查 Get Product，30 天重查、失败 1 天重试，1214.614）、`co_state`（各户同步状态）、`co_settings`（爆单门槛、官号关键词）；RPC `co_query(start,end,countries)` 仅 service_role。RLS 开、无策略。
- GMV MAX监控规则（`/gmv-max-monitor`，tab `gmv-max-monitor`，1130.387）：表 `gmm_settings`（站点、规则参数 jsonb、定时游标）、`gmm_adv`（广告户时区）、`gmm_campaign`（广告组名称/状态/目标 ROI/商品列表）、`gmm_intraday`（历史当天累计 组×商品×素材，滚动 50 小时）、`gmm_snap`（每份快照的当地时刻/错误）、`gmm_product`（商品详情 listing 名、第一个 SKU）；`sku_product_map.row_no`（飞书行号）。完整日复用 `co_daily`。路由 `api/public/hooks/gmv-max-monitor{,-cron}.ts`，逻辑 `src/lib/gmv-max-monitor.server.ts`，pg_cron `gmv-max-monitor` 自 1213.606 起停用，保留手动能力和历史数据。规则按需计算不落库。
- 日期 = 广告户时区自然日（素材级无小时维度）；主 SKU = 商品在飞书 SKU 匹配表的第一行货号（0102.878 **变更**，原「出现最多」；去包装后缀，两货号写成 AR402+AR406）。
- 月度 / 混剪（0102.878，migration 20270102180000，`src/lib/mat.server.ts`）：`mat_month`（月 × 站点 × VID × 商品，不含商品卡）、`mat_vid`（视频 → 达人归并键）、`mat_pid`（商品 → 货号）、`mat_mix`（混剪登记，软删除）；自然 / 广告 = `aff_order_lines.ads_rate` 有无。口径与回退见 `docs/CREATOR_ORDERS_PLAN.md` §12。

### 投放分析（0102.867，migration 20270102140000；专题 docs/AD_ANALYSIS.md）
- `ad_analysis(起,止)` 读 `co_daily` / `co_campaign` / `co_vid` / `co_vid_status`，缓存 `co_payload_cache`（site_key `#ad`）；`ad_prefs` = 账号 → 门槛。路由 `/api/public/hooks/ad-analysis`（query / prefs / save_prefs / media；x-cron-key = 写飞书）。旧 Edge Function `gmv-max-daily` 不再被页面调用，留作回退。

### SKU 主表 sku_catalog（1215.621，平行期）
- 来源：`sku-catalog-sync` action `api` 每晚用 Search Products（202502，全部状态）列 11 个授权店，主键 国家+SKU ID；国家代码 `siteCode`：MX 三店按应用（MX-AR/SJ/NE）、应用 ph2 = PH2、其余 region。
- 比对：action `compare` 读源表「SKU匹配表-TK」A–N，与库逐行比，整张重写同文档「SKU匹配表-TK-比对」（A–M 同源表、N 商家SKU修正、O 状态、P 首次出现、Q 最后核对、R 比对结果、S 处理、T 飞书原值）；N/S 人工填，次晚读回库（`sku_override` / `decision`）。
- 字段归属：A–F 与状态 = 接口；G–M（成本、净重、备注、SPU）= 飞书；商家 SKU 以后台为准（负责人 Q1）。
- 平行期 `sku_product_map` 仍由 `feishu-read-sku` 从飞书同步；切换开关 `sku_sync_state.state.sku_source`（feishu / api），切换后改由 `sku_catalog` 重建。

### 视频发布（2026-12-23，migration 20261223100000_video_post.sql，1223.741）
- 页面 `/video-post`（tab `video-post`，无分组）；接口 `/api/public/hooks/video-post`（口令 + 本页权限）；定时 `video-post-morning` / `video-post-night` → `/api/public/hooks/video-post-cron`（x-cron-key）。不涉及 Edge Function。
- 表：`vp_accounts`（达人令牌）、`vp_oauth_states`、`vp_uploads`、`vp_jobs`（`client_key` 防重复提交）、`vp_tag_groups`；仅 service_role 可读写。函数 `vp_claim`（锁账号 → 查状态 / 时间 / 额度 → 占用任务）、`vp_disconnect`。
- 授权回调 `/oauth/tts/callback/$app` 与店铺授权共用，state 前缀 `vp_` 归视频发布。流程、回退、待决策见 `docs/VIDEO_POST.md`。
