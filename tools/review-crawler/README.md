# 评价自动采集（紫鸟 + Seller Center 评价页）

每天自动做一遍以前手动用插件做的事：用紫鸟打开各店铺 → Seller Center「评价」页 → 翻页取评价 → 直接入库「评论查看」（等同「数据 → 上传抓取表」，不再导 Excel）。

- 取数方式与 webscraper 插件「TK评论抓取」的「接口直连」相同：页面加载时发出的评论请求当模板，只改页码 / 每页条数 / 评价时间，经页面自身发送（签名由页面补）。`vendor/` 是插件原代码。
- 默认日期段 = 页面时区的昨天往前 14 天（重叠采集，晚到的评价也能补上）；系统里「抓取覆盖至」更早时自动从那天之后补起（最多 120 天）。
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
   到网页「评论查看 → 数据」看该站点「抓取覆盖至」是否变成昨天。
11. 每天定时：Windows「任务计划程序」→ 创建基本任务 → 每天 03:20（新加坡/北京时间）→ 启动程序 `D:\review-crawler\run.bat` → 完成后在属性里勾「不管用户是否登录都要运行」与「唤醒计算机运行此任务」。电脑要开机、不能睡眠。

## 常用命令

| 命令 | 作用 |
|---|---|
| `node crawl.mjs` | 全部启用的店铺：采集并入库（计划任务跑这个） |
| `node crawl.mjs --site PH,TH` | 只跑指定站点 |
| `node crawl.mjs --site PH --learn-time` | 学评价时间字段（手动在页面选日期并查询一次） |
| `node crawl.mjs --dry-run` | 只采不入库，结果存 `logs\` |
| `node crawl.mjs --site PH --from 2026-10-01 --to 2026-11-29` | 指定日期段（补历史；超过 1 万条自动按天对半拆） |
| `node crawl.mjs --days 30` | 默认日期段改为近 30 天 |
| `node crawl.mjs --keep-open` | 跑完不关紫鸟店铺窗口（排查用） |

## 出错时

- 日志：`logs\run-时间.log`；失败会发飞书（填了 `feishu_webhook`）。
- 「跳到了登录页」：在紫鸟里打开该店铺手动登录一次 Seller Center。
- 「没捕获到评论接口请求」/「没识别出页码参数」：评价页改版了。用插件「诊断 → 运行探针 → 复制诊断」发给开发。
- 「采集不完整，未入库」：请求里没有评价时间字段 → 跑一次 `--learn-time`（第 8 步）。
- 紫鸟相关报错（登录失败、启动后无响应）：检查账号密码、WebDriver 权限、是否有普通模式紫鸟开着。

## 开发

`npm test`：用模拟评价页验证（需 Chromium，`CHROME_PATH` 指定）。插件更新后把 `webscraper-rebuilt/tiktok_core.js`、`tiktok_capture_hook.js` 重新复制到 `vendor/`。
⚠️ 紫鸟 WebDriver 接口形态取自第三方 SDK `yuehua-ziniao-webdriver` 0.1.24 源码，未对照官方文档；真实店铺的评价接口字段、签名、时区以首次试跑为准。
