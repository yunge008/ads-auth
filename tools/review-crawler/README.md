# 评价自动采集（紫鸟 + Seller Center 评价页）

每天自动做一遍以前手动用插件做的事：用紫鸟打开各店铺 → Seller Center「评价」页 → 翻页取评价 → 直接入库「评论查看」（等同「数据 → 上传抓取表」，不再导 Excel）。

- 取数方式与 webscraper 插件「TK评论抓取」的「接口直连」相同：页面加载时发出的评论请求当模板，只改页码 / 每页条数 / 评价时间，经页面自身发送（签名由页面补）。`vendor/` 是插件原代码。
- 默认日期段 = 页面时区的今天（`lag_days`，默认 0 = 抓到最新）往前 60 天；最近两天评价页还没出全，星级条数由系统先用接口补、之后的夜里重抓覆盖（至少 60 天，负责人 2026-12-02：重叠采集，晚到的评价能补上、买家改评论能发现）；系统里「抓取覆盖至」更早时自动从那天之后补起（最多 120 天）。
- 入库按「站点 + 日期段」整段替换，重复跑不会重复计数；**采集不完整时不入库**，并发飞书。

## 部署（一次性，在那台常开的 Windows 电脑上）

1. 装 Node.js 20 或更高（nodejs.org 下载 LTS 安装包，一路下一步）。
2. 下载本目录：GitHub `yunge008/ads-auth` → `tools/review-crawler` 整个文件夹，放到如 `D:\review-crawler`。
3. 在该文件夹打开命令行，运行：
   ```bat
   npm install
   ```
   （只装 `playwright-core`，不下载浏览器，用的是紫鸟自己的内核。）
4. 紫鸟：联系紫鸟客服给账号开通 **WebDriver 权限**；确认企业名 / 用户名 / 密码。跑脚本时**不要同时开着普通模式的紫鸟**。
5. 本系统：设置 → 账号管理，新建账号「评论自动采集」，只勾「评论查看」页面权限，设一个密码。
6. 复制 `config.example.json` 为 `config.json`，填写：
   - `ziniao.client_path`：紫鸟程序路径（桌面快捷方式右键 → 属性 → 目标）；`company` / `username` / `password`。
   - `ads_auth.account_name` / `passcode`：第 5 步的账号名和密码（其余两项不用改）。
   - `feishu_webhook`：失败提醒的飞书机器人地址（可空）。
   - `stores`：每个店铺一行。`ziniao_store` = 紫鸟里的店铺名（第 7 步列出来复制）；`url` = 在该店铺窗口打开评价页后地址栏的地址；`site` 用系统站点代码（PH / TH / VN / MY / SG / JP / US / MX-AR / MX-NE / MX-SJ）；`"enabled": false` = 每天的计划任务（不带 `--site`）跳过这个店；用 `--site` 点名时照样会跑，方便先逐个试跑。站点代码必须是「评论查看」里已有的：PH / PH2 / TH / VN / MY / SG / JP / US / MX-AR / MX-NE / MX-SJ。
7. 列出紫鸟店铺名：
   ```bat
   node crawl.mjs --list-stores
   ```
8. 学评价时间字段（每个评价页地址只需一次；页面默认请求不带评价时间，不学就只能翻到 1 万条）：
   ```bat
   node crawl.mjs --site PH --learn-time
   ```
   紫鸟打开评价页后，在页面上选「评价时间 / 日期范围」（任意几天）→ 点查询。看到「已学到时间字段」即可。结果存 `time-fields.json`，同一评论接口的其他站点自动沿用；评价页改版后重学一次。
9. 先试跑一个店，只采不入库：
   ```bat
   node crawl.mjs --site PH --dry-run
   ```
   看输出里是否有「已套用学到的时间字段」、「采到 N 条（日期段内 …）」是否合理；明细在 `logs\PH 日期_日期.json`。
10. 正式跑一次（入库）：
   ```bat
   node crawl.mjs --site PH
   ```
   到网页「评论查看 → 数据」看该站点「抓取覆盖至」是否更新。
11. 每天定时（2026-12-03 起改用 Windows 任务计划程序；原来的常驻窗口会卡住无反应）：管理员 PowerShell 在本目录运行
    ```bat
    powershell -ExecutionPolicy Bypass -File .\install-task.ps1
    ```
    - 建任务「评价自动采集」：每天 03:20 打开窗口运行 `nightly.bat` → 关你的紫鸟 → 采集入库 → 重开紫鸟 → 打开你的紫鸟（跑之前没开也会打开）→ 窗口自动关闭。改时间：`install-task.ps1 04:00` 再跑一次。
    - 睡眠时自动唤醒（需「电源选项 → 允许使用唤醒定时器」为启用）；错过时间（关机）开机后补跑；单站点最多 10 分钟、整次最多 90 分钟（`total_timeout_min`），超时也会重开紫鸟并关窗口。
    - 电脑要保持登录（可锁屏，注销不行）。不要在运行窗口里点鼠标（cmd 快速编辑会暂停程序）。
    - 脚本会删掉旧的开机常驻；已打开的「review-crawler scheduler」窗口手动关掉。`run.bat` 不带参数的常驻方式不再使用。
    - 每次执行明细 `logs\run-*.log`，结果也在系统「评论查看 → 数据 → 紫鸟爬取记录」。
    - 同时建「评价自动采集-补跑」（1211）：默认主任务 3 小时后（03:20 → 06:20）补跑一次主任务失败的站点，跑完飞书报补跑结果；主任务全成功时它打开窗口后立即退出，不关、不开紫鸟。补跑时间另指定：`install-task.ps1 03:20 09:00`。注意补跑会像主任务一样关掉你正在用的紫鸟。

## 和你自己用的紫鸟共用一台电脑

- 默认：跑采集前，如果你平时用的紫鸟（普通模式）开着，脚本会**直接关掉它**（未保存的操作会丢），以自动化模式启动；跑完退出自动化模式，**重新打开普通模式的紫鸟**。只在本次关过时才重开；中途出错也会重开。
- `config.json` 的 `ziniao` 里可选：
  - `"close_normal": false` —— 不关你的紫鸟（开着就会启动失败、发飞书）。
  - `"reopen_after": false` —— 跑完不重开。
  - `"extra_exe": ["xxx.exe"]` —— 关紫鸟时一起结束的其他进程名（若关掉后任务管理器里还有紫鸟的店铺窗口进程，把进程名填这里）。
- 也可以手动关 / 开（例如临时腾出电脑）：
  ```bat
  node crawl.mjs --close-ziniao
  ```
  ```bat
  node crawl.mjs --open-ziniao
  ```

## 常用命令

| 命令 | 作用 |
|---|---|
| `run.bat` | 启动每日调度（最小化常驻，见第 11 步） |
| `node crawl.mjs`（或 `run.bat` 带任意参数） | 立即执行一次：全部启用的店铺采集并入库 |
| `node crawl.mjs --site PH,TH` | 只跑指定站点 |
| `node crawl.mjs --site PH --learn-time` | 学评价时间字段（手动在页面选日期并查询一次） |
| `node crawl.mjs --dry-run` | 只采不入库，结果存 `logs\` |
| `node crawl.mjs --site PH --from 2026-10-01 --to 2026-11-29` | 指定日期段（补历史；超过 1 万条自动按天对半拆） |
| `node crawl.mjs --days 30` | 默认日期段改为近 30 天 |
| `node crawl.mjs --keep-open` | 跑完不关紫鸟店铺窗口、不重开普通紫鸟（排查用） |
| `node crawl.mjs --close-ziniao` / `--open-ziniao` | 只关 / 只开紫鸟 |
| `node crawl.mjs --retry-failed` | 只补跑上一次定时全量运行失败的站点（记录在 `logs\retry-pending.json`，20 小时内有效，只补一次） |

## 手动批量下载订单 / 财务 / 联盟订单（export.mjs，只手动运行）

和评价采集共用紫鸟连接与 `config.json`，但**不进计划任务**（`nightly.bat`、`install-task.ps1`、`scheduler.mjs` 都不调用它）。按 `stores` 的顺序逐个店铺打开紫鸟，每个站点依次下载：

| 表 | 日期段 | 页面上的操作 | 存成 |
|---|---|---|---|
| 订单 | 本年 1 月 1 日 ~ 今天；店铺写了 `orders_from`（如 PH `2026-08-01`）且更晚就从它起；`--from` / `--to` 可指定 | 管理订单 → 筛选 → 订单创建时间 → 应用 → 导出 → 筛选出的订单 + Excel | `{站点} 订单 yymmdd-yymmdd.xlsx` |
| 财务 | 看 `finance_dir` 里已有的 `{站点} 财务 yymmdd-yymmdd.xlsx`：只认结束日是月底的整月文件，从它们连续覆盖到的最后一个月的**下个月**起重下（截断文件如 `261001-261118` 不算覆盖）；到上月底的整月 2～3 个月一个文件（每个 ≤ 90 天），本月 1 日 ~ 今天单独一个；新文件全部下成功后**删除被覆盖的旧截断文件** | 财务 → 结算单 → 按订单查看 → 导出 → 时间范围 → 确认 → 导出历史记录 → 下载 | `{站点} 财务 yymmdd-yymmdd.xlsx` |
| 联盟订单 | 上一个整月（`--month 2026-10` 可指定） | 联盟订单 → 导出订单 → 每个订单类型（达人订单 / 联盟服务商订单，从页面读）→ 订单创建时间 → Excel → 导出 → 导出记录 → 下载 | `{yy}.{月}月{订单类型} {站点}.xlsx` |

例：MY 已有 `MY 财务 260801-260930`、`MY 财务 261001-261118`，12-17 运行 → 9 月底前整月已有、10-01~11-18 是截断文件 → 下载 `MY 财务 261001-261130`、`MY 财务 261201-261217`，两个都成功后删除 `MY 财务 261001-261118`（任一失败就保留旧文件；`exports.finance_delete_superseded: false` 可关掉删除）。12-20 再跑 → 下 `261201-261220`，删 `261201-261217`。目标文件已存在就跳过（`--force` 重下覆盖）；除上面这种被覆盖的旧截断财务文件外，不删、不改目录里的其他文件。

**配置**（`config.json`）：
- `"exports"`：`orders_dir` / `finance_dir` / `affiliate_dir` 三个保存目录（必填）；`finance_from`：某站点目录里一个财务文件都没有时从哪天所在月起（不填 = 同订单起点）；`wait_min`：等平台生成文件最多几分钟（默认 15）；`browser_download_dir`：紫鸟浏览器自己的下载目录（只有收不到下载事件时才用，见下）；三个 `*_date_format`：往页面日期框里打字的格式（按录屏：订单 `YYYY-MM-DD`、财务 `DD/MM/YYYY`、联盟 `YYYY/M/D HH:mm:ss`）。
- 每个店铺：`orders_from`（可选）；`affiliate_url`（联盟订单页地址，含 `shop_id`，不填就跳过联盟订单）；`order_url` / `finance_url`（可选，默认用评价页地址的域名 + `/order?shop_region=…` / `/finance/bills?shop_region=…&tab=overview`）；`orders_date_format` / `finance_date_format` / `affiliate_date_format`（可选，某店铺日期格式和东南亚不同时单独设，如 US 可能是 `MM/DD/YYYY`）；`export`（`true` / `false`，不写就跟 `enabled` 一样——只想下载、不采评价的店铺写 `"enabled": false, "export": true`）。

**命令**（也可双击 `export.bat`，参数相同）：

| 命令 | 作用 |
|---|---|
| `node export.mjs --plan` | 只列出每个站点要下哪些文件（按本机日期算），不打开紫鸟。**先跑这个核对** |
| `node export.mjs --site MY` | 只跑 MY（订单、财务、联盟都下） |
| `node export.mjs --site MY,PH --only finance` | 只下财务表（`--only` 可写 `orders,finance,affiliate` 任意组合） |
| `node export.mjs --from 2026-03-01 --to 2026-11-30` | 订单表指定日期段 |
| `node export.mjs --finance-from 2026-06-01` | 财务表不看目录里已有文件，从 6 月起重下 |
| `node export.mjs --month 2026-10` | 联盟订单下 10 月 |
| `node export.mjs --keep-open` / `--reopen` / `--force` | 同评价采集；`--force` 覆盖已存在的文件 |

**注意**：
- 不要和夜里的评价采集同时跑（两边都要用紫鸟的自动化模式）。
- 日志 `logs\export-时间.log`；某一步失败会存截图和弹层 HTML（`logs\export-站点-类型-时间.png/.html`），把它们发给开发即可对照修改。
- 遇到滑动验证、跳登录页：该文件记失败，接着下一个；脚本不处理验证。
- ⚠️ 未在真实店铺上跑过：页面元素按 12-17 马来站录屏（中文界面）写，其他站点（尤其 PH 本土店 `seller-ph.tiktok.com`、US、MX）界面可能不同；紫鸟浏览器里点「下载」能不能被脚本接住（下载事件）也要首次试跑确认，接不住时在 `exports.browser_download_dir` 填紫鸟的下载目录。

## 出错时

- 日志：`logs\run-时间.log`；失败会发飞书（填了 `feishu_webhook`）。
- 「跳到了登录页」：在紫鸟里打开该店铺手动登录一次 Seller Center。
- 「没捕获到评论接口请求」/「没识别出页码参数」：评价页改版了。用插件「诊断 → 运行探针 → 复制诊断」发给开发。
- 「采集不完整，未入库」：请求里没有评价时间字段 → 跑一次 `--learn-time`（第 8 步）。
- 紫鸟相关报错（登录失败、启动后无响应）：检查账号密码、WebDriver 权限、是否有普通模式紫鸟开着。
- 「遇到滑动验证码」：脚本不处理验证，判该站失败、不在当次重试；飞书消息末尾附一条 PowerShell 命令（`cd "本目录"; node crawl.mjs --reopen --site 失败站点`），在紫鸟里打开该店铺评价页手动过完验证后复制运行即可；手动跑成功的站点会从待补跑里划掉，没跑的仍由补跑任务再试一次。是否滑动验证：采集失败时检查店铺所有标签页有没有看得见的验证弹层或「拖动滑块」等字样（1211 起不再只在卡住超时后才检查）。想少触发就放慢节奏（`config.json` 可选，不写用默认）：`delay_ms`（每页基础间隔，默认 800 毫秒）× 随机 1～(1+`delay_jitter`，默认 1) 倍；每 `rest_every`（默认 25）页随机歇 `rest_sec`（默认 8～20 秒）；同一店铺换站点前随机等 `site_gap_sec`（默认 20～60 秒）。

## 开发

`npm test`：用模拟评价页验证（需 Chromium，`CHROME_PATH` 指定）；`node --test test/exportPlan.test.mjs` 只测手动下载的日期计算（不需要浏览器）。插件更新后把 `webscraper-rebuilt/tiktok_core.js`、`tiktok_capture_hook.js` 重新复制到 `vendor/`。
⚠️ 紫鸟 WebDriver 接口形态取自第三方 SDK `yuehua-ziniao-webdriver` 0.1.24 源码，未对照官方文档；真实店铺的评价接口字段、签名、时区以首次试跑为准。
