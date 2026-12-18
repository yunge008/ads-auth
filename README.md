# TikTok Feishu Hub

内部运营工具，打通**飞书表格**与 **TikTok Business API**，实现素材广告授权自动化 + GMV Max 报表自动拉取。

---

## 业务背景

运营人员在飞书各自的 sheet 中填写待授权素材（达人视频 VID + 平台授权码 + 国家），工具负责：

1. 从飞书批量拉取素材
2. 匹配对应国家的 TikTok 广告户
3. 调用 TikTok API 完成授权
4. 将结果（已授权 / 代码过期 / 代码有误等）回写飞书

同时每天自动拉取 GMV Max 广告报表（VID 级），供团队在前端查询分析。

---

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | TanStack Start (React 19, 文件路由) + shadcn/ui + Tailwind 4 + TanStack Query |
| 后端 | Supabase Edge Functions (Deno，约 20 个函数) |
| 数据库 | Supabase Postgres + pg_cron |
| 部署 | Lovable 托管（bun/vite），前后端双向同步 `main` 分支 |
| 鉴权 | 自定义口令体系（非 Supabase Auth），按 tab 分配权限 |

---

## 待办总览

按功能线整理的现状 / 待办 / 注意事项：**[docs/ROADMAP.md](docs/ROADMAP.md)**（负责人看这一份即可；任务认领在 `docs/PLAN.md`，完工日志在 `docs/WORKLOG.md`）。

| 功能线 | 一句话现状 |
|---|---|
| 素材授权 | 手动 + 每日 08:00 自动授权在用 |
| GMV Max 取数 | ⚠️ 每日同步 2026-10-12 起暂停，待定取数方案 |
| GMV Max 建组 / 迁移 | 批量 / 单条 / 账户复制在用，走免费服务端路由 |
| GMV 归因 | 每晚快照在用；V3 引擎切换阶段 3 ②–⑨ 待做 |
| 达人建联 | P0 实测通过，仅「申样审核建议」上线；定向计划 / 批样 / 插件 / 多账户待开发 |
| 店铺运营 | 数据导出、SEA 库存、上架工具链部分上线 |
| 本地紫鸟工具 | 评价每天自动采集入库；订单 / 财务 / 联盟订单表手动批量下载（见下方「本地工具」） |

---

## 页面（左侧导航分组）

| 分组 | 页面 | 路由 |
|---|---|---|
| 素材授权 | 执行授权 / 发样及素材统计 / 素材成效 | `/` `/connection-stats` `/material-performance` |
| GMV Max | 新建广告组 / 数据查阅 | `/gmv-max-create` `/feishu-data` |
| GMV 归因 | 归因结果 / 归因管理 | `/gmv-attribution` `/gmv-attribution-admin` |
| 达人建联 | 达人建联 | `/outreach` |
| 店铺 | 数据导出 / SEA 库存 | `/tts-export` `/sea-inventory` |
| 置底 | 设置 / API 测试 | `/settings` `/api-test` |

分组在 `src/lib/tabs.ts` 的 `group` 字段配置；权限仍按单个页面 key 分配。

---

## 核心数据流

### 1. 手动授权流

```
飞书素材表
  └─ feishu-read（拉取启用人员的所有 sheet，过滤未授权）
       └─ 前端筛选 + 展示
            └─ authorize-batch（按广告户并发，≤8，同户串行，≤3 QPS，429 指数退避）
                 └─ feishu-writeback（回写状态列 + 授权记录 sheet）
```

素材状态枚举：`待授权` / `授权中` / `已授权` / `代码过期` / `代码删除` / `代码有误` / `代码涉及多素材` / `视频不可见` / `API错误` / `无授权账号`

### 2. 自动授权流（每日定时）

```
pg_cron（北京 08:00 = UTC 00:00）
  └─ POST /api/public/hooks/authorize-cron
       ├─ feishu-read（拉全部待授权素材）
       ├─ authorize-batch（最多 4 轮收敛，10 分钟硬预算）
       ├─ feishu-writeback（回写结果）
       └─ 飞书自定义机器人通知（FEISHU_BOT_WEBHOOK）
            └─ upsert authorize_cron_state（记录每次运行结果）
```

通知内容示例：`✅ 成功 12 条 ｜ ❌ 失败 2 条 ｜ ⚠️ 无授权账号 1 条`

### 2.5 飞书基础数据自动同步（每晚）

```
pg_cron（北京 23:00 = UTC 15:00）
  └─ POST /api/public/hooks/feishu-sync-cron
       ├─ feishu-read-connection-stats（发样及素材统计）
       ├─ attribution-sync-creators（达人登记：建联 + 归档 + 剪辑）
       ├─ attribution-feishu / sync-targets（GMV 目标）
       └─ attribution-feishu / sync-handovers（站点交接）
            ├─ upsert gmv_max_sync_state('feishu_nightly_sync')
            └─ 有失败时发飞书机器人通知（FEISHU_BOT_WEBHOOK）
```

排在归因快照（北京 23:30 的 `attribution-cron`）之前半小时：快照按「当下的登记数据」现算，先同步完当晚快照才用得上当天的新数据。四步串行、互不影响，单步 4 分钟超时。

### 3. GMV Max 报表流

```
pg_cron（北京 03:00 拉昨日全量；每小时拉今日增量）
  └─ GET /api/public/hooks/gmv-max-cron
       └─ gmv-max-sync（单 token 串行，≤3 QPS，80s 软超时 + remaining_* 续跑）
            └─ gmv_max_vid_daily（写入/更新，country×advertiser×campaign×item×day）
                 └─ gmv-max-daily-report（服务端聚合）→ 前端展示
```

### 4. Token 管理流

```
TikTok OAuth 授权
  └─ tiktok-oauth-init → 跳转 TikTok 授权页
       └─ /oauth/tiktok/callback → tiktok-oauth-exchange
            └─ tiktok-connections（存储 access_token + advertiser_ids）
```

---

## 本地工具：紫鸟自动化（tools/review-crawler）

在一台常开的 Windows 电脑上运行的 Node 脚本，通过**紫鸟浏览器**登录各店铺的 TikTok Shop 卖家中心，完成接口拿不到、或需要卖家中心页面才能导出的工作。脚本不在 Lovable / Supabase 上运行，只把评价数据写回本系统。完整的部署步骤、参数和排错见 **[tools/review-crawler/README.md](tools/review-crawler/README.md)**。

### 共用的实现路径

```
config.json（紫鸟账号、店铺列表、目录；本机文件，不进仓库）
  └─ lib/ziniao.js：以 WebDriver 模式启动紫鸟（ziniao.exe --run_type=web_driver，本地 HTTP 接口）
       ├─ getBrowserList → 按 config.stores[].ziniao_store 找到紫鸟店铺
       └─ startBrowser → 拿到店铺浏览器的调试端口
            └─ playwright-core connectOverCDP 连上紫鸟自带的浏览器（不另装浏览器）
                 └─ 在店铺窗口里开页签操作卖家中心页面
```

- 普通模式的紫鸟开着时，脚本会先关掉它，再以自动化模式启动；跑完后重新打开普通模式（`ziniao.close_normal` / `reopen_after` 可关）。
- 遇到滑动验证时，评价采集会把该站点判为失败，并在飞书消息里给出补跑命令；批量下载会响铃并把窗口切到前面，等人拖完，最多等 30 分钟。
- 日志都在 `tools/review-crawler/logs/`。出错时留截图和页面 HTML。

### 1. 评价自动采集（crawl.mjs，每天定时）

- **用途**：TikTok Shop 没有「评价内容」接口（已复核官方 414 个接口），所以每天从卖家中心「评价」页把评价抓下来，写入本系统「评论查看」。这取代了以前手动用插件导 Excel 再上传的做法。
- **逻辑**：
  - 打开评价页，截获页面自己发出的评论请求作为模板，只改页码、每页条数、评价时间，再由页面自身发送（签名由页面补）。和插件「TK评论抓取」的「接口直连」是同一套办法，`vendor/` 里是插件原代码。
  - 默认抓「今天往前 60 天」，重叠采集：晚到的评价能补上，买家改评论也能发现。如果系统里「抓取覆盖至」更早，就从那天之后补起，最多 120 天。
  - 入库按「站点 + 日期段」整段替换，重复跑不会重复计数。采集不完整时不入库，并发飞书。
- **实现路径**：`crawl.mjs` → `lib/crawl.js`（取请求模板、翻页、超过 1 万条按天对半拆）→ `lib/payload.js`（组装入库数据）→ `lib/adsauth.js`（用「评论自动采集」账号调用 Edge Function `reviews`，等同「数据 → 上传抓取表」）。定时用 Windows 任务计划程序：`install-task.ps1` 建「评价自动采集」（每天 03:20 运行 `nightly.bat`）和「评价自动采集-补跑」（3 小时后只补跑失败的站点）。
- **操作方法**：
  1. 一次性部署：装 Node 20+ → 在本目录 `npm install` → 紫鸟开通 WebDriver 权限 → 本系统建账号「评论自动采集」（只勾「评论查看」）→ 复制 `config.example.json` 为 `config.json` 并填写 → 运行 `node crawl.mjs --list-stores` 复制店铺名。
  2. 每个评价页学一次时间字段：`node crawl.mjs --site PH --learn-time`（在页面上选一次评价时间并查询）。
  3. 试跑：`node crawl.mjs --site PH --dry-run`（只抓不入库）→ `node crawl.mjs --site PH`（入库），再到「评论查看 → 数据」看「抓取覆盖至」。
  4. 建定时：管理员 PowerShell 运行 `powershell -ExecutionPolicy Bypass -File .\install-task.ps1`。
  5. 失败补跑：`review-crawl --reopen --site 站点`，或 `review-crawl --retry-failed --reopen`（需先运行一次 `install-path.ps1`，之后在任意目录都能用）。
- **结果在哪**：网页「评论查看 → 数据 → 紫鸟爬取记录」、`logs/run-*.log`、飞书失败提醒。

### 2. 手动批量下载订单 / 财务 / 联盟订单表（export.mjs，只手动运行）

- **用途**：从卖家中心导出月度存档用的三类 Excel，存进 OneDrive 的三个目录（`config.json` 里的 `exports.orders_dir` / `finance_dir` / `affiliate_dir`）。不进计划任务。
- **要下哪些文件**（`lib/exportPlan.js`，有单测）：

  | 表 | 日期段 | 文件名 |
  |---|---|---|
  | 订单 | 当年 1 月 1 日到今天；店铺设了 `orders_from`（如 PH 从 2026-08-01）且更晚就从它起 | `{站点} 订单 yymmdd-yymmdd.xlsx` |
  | 财务（按结算日期） | 只认结束日是月底的整月文件。从整月文件覆盖到的最后一个月的下个月起，整月按 2～3 个月一段（每段 ≤90 天），本月 1 日到今天单独一段。新文件全部成功后，删除被替代的旧截断文件 | `{站点} 财务 yymmdd-yymmdd.xlsx` |
  | 联盟订单 | 上一个整月，页面上每种订单类型一个文件 | `{yy}.{M}月{订单类型} {站点}.xlsx` |

  同名文件已存在就跳过（`--force` 重下）。联盟某类型导出为 0 单时没有文件，记入本机 `export-zero.json`，以后不再查。
- **运行逻辑**：
  1. 先按本机日期列出每个站点的「已有数据」和计划矩阵（行 = 站点，列 = 订单表、财务表 1..N、联盟表 1..N）。
  2. 只启动有「待执行」文件的紫鸟店铺。全部已有时不启动紫鸟。
  3. 所有店铺同时跑。PH / TH / VN / MY / SG 共用一个紫鸟窗口，每个站点、每类表各开一个页签同时做，每个店铺同时最多 6 个页签（`exports.tabs_per_store`）。点页面的步骤轮流把页签切到前台再做。
  4. 每个文件的操作：打开页面 → 筛选 → 在日历上点选日期 → 提交导出 → 在导出记录里认领新出现的文件 → 等它生成好 → 下载并改名。导出只提交一次，最多等 `wait_min` 分钟（默认 60），等超时记失败，不自动重新提交。财务多段、联盟多类型都是一起提交、一起等。
  5. 降低风控：已经开着的店铺窗口不关也不重开；点击、翻页、两次提交、刷新记录之间的间隔都是随机的；同一店铺两个任务开始之间随机隔 8～25 秒。
  6. 一个紫鸟店铺的站点全部做完就关掉它的窗口。最后打印汇总矩阵、失败明细和补跑命令。
- **站点差异**（`lib/exportUi.js`，都按页面上看得见的文字找元素）：
  - 订单先切到「全部」页签。US 的导出是图标按钮，日历头是「月 / 年」。
  - 财务分两种页面：多数站点是「结算单 → 按订单查看」；PHL 是「交易」页，在「已结算」下导出，用「导出历史记录」看记录。
  - US / MX 当地还没到今天时，结束日自动退一天，文件名也跟着改。
- **实现路径**：`export.mjs`（计划、调度、并行页签、汇总）→ `lib/exportPlan.js`（日期段和文件名）→ `lib/exportUi.js`（页面操作、日历点选、等文件、下载）→ `lib/exportView.js`（彩色矩阵；终端底部的进度矩阵每 5 秒刷新）。
- **操作方法**（在 `tools/review-crawler` 目录，Windows PowerShell 或 cmd）：

  | 命令 | 作用 |
  |---|---|
  | `git pull` | 先更新代码 |
  | `node export.mjs --plan` | 只看计划矩阵，不打开紫鸟 |
  | `node export.mjs` | 全量运行（只下缺的文件） |
  | `node export.mjs --site US,PHL --only orders,finance` | 只跑指定站点和类型（汇总末尾会给出补跑命令，可直接复制） |
  | `node export.mjs --month 2026-10` / `--from … --to …` / `--finance-from 2026-06-01` | 指定联盟月份、订单日期段，或财务从某月起重下 |
  | `node export.mjs --force` | 已有的文件也重下，0 单记录也重查 |

  不要和夜里的评价采集同时跑，两边都要用紫鸟的自动化模式。
- **核对下载结果**：可以让本地 Codex / Claude 只读核对各文件里数据的实际日期范围、站点、行数是否和文件名、日志对得上。

---

## 数据库主要表

| 表 | 说明 |
|---|---|
| `app_accounts` | 系统账号与权限（自定义口令） |
| `staff_sheets` | 人员与飞书 sheet 映射 |
| `tiktok_connections` | TikTok OAuth token，一对多 advertiser_ids |
| `advertiser_countries` | 广告户与国家映射 |
| `gmv_max_vid_daily` | GMV Max 明细大表（含 4 条性能索引） |
| `gmv_max_sync_state` | 报表同步状态（续跑游标） |
| `authorize_cron_state` | 自动授权每日运行记录 |
| `staff_vid_map` | 人员与 VID 对应关系 |
| `sku_product_map` | SKU / 产品映射 |

---

## Edge Functions

| 分类 | 函数 |
|---|---|
| 飞书 | `feishu-read` / `feishu-read-sku` / `feishu-read-editors` / `feishu-read-bd-vids` / `feishu-writeback` / `staff-sheets` |
| TikTok 授权 | `tiktok-oauth-init` / `tiktok-oauth-exchange` / `tiktok-connection-save` / `tiktok-connections` / `bc-list-advertisers` / `authorize-batch` |
| GMV Max | `gmv-max-sync` / `gmv-max-query` / `gmv-max-daily-report` |
| 其他 | `app-accounts` / `data-preview` |
| 共享 | `_shared/auth.ts`（口令校验 + service role client）/ `_shared/feishu.ts`（tenant token / 分页读 sheet / CORS） |

所有被 cron 调用的函数（`feishu-read` / `authorize-batch` / `feishu-writeback` / `gmv-max-sync`）支持 `x-cron-key` header，通过 `verify_gmv_cron_key` RPC 校验 vault secret 以绕过 admin 口令。

---

## 已知约束

- TikTok API 限速 ≤3 QPS，429 时指数退避（最多 4 次重试）
- Edge Function 软超时 80s，GMV Max 通过 `remaining_*` 字段实现跨请求续跑
- 飞书 values v2 单响应约 5000 cells，`readRange` 已做 500 行分块
- `gmv_max_vid_daily` 行数线性增长，性能优化路线：索引（已落库）→ rollup 表 → 按月分区
- DB 改动只走 `supabase/migrations/` 新文件，不改历史 migration

---

## 环境变量 / Secrets

| 变量 | 用途 |
|---|---|
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | 飞书应用凭证 |
| `TIKTOK_APP_ID` / `TIKTOK_APP_SECRET` | TikTok Business 应用凭证 |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Supabase 连接 |
| `ADMIN_PASSCODE` | root 管理员口令兜底 |
| `FEISHU_BOT_WEBHOOK` | 飞书自定义机器人 webhook，用于自动授权结果通知 |
| vault: `gmv_max_cron_secret` | cron 调用 Edge Function 的旁路密钥 |

---

## 本地开发

```bash
# 安装依赖
bun install

# 启动开发服务器
bun dev

# 部署 Edge Functions
supabase functions deploy <function-name>
```

> 开工前先 `git pull`，完工后 commit + push。协作规则详见 `AGENTS.md`，任务板见 `docs/PLAN.md`。

---

## 多工具协作

本项目由 **Lovable**（主力开发）+ **Claude / Codex**（辅助）+ **人类**（决策）协同维护。

- `AGENTS.md` — 协作规则
- `docs/ARCHITECTURE.md` — 架构详情
- `docs/PLAN.md` — 当前任务板
- `docs/WORKLOG.md` — 完工日志（只追加）
