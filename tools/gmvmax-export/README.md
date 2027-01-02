# GMV Max 明细按月导出（gmvmax-export）

两种取数，存到同一个文件夹，互相对照（负责人 2027-01-02：要网页下载版，和接口版对照）：

| 脚本 | 取数方式 | 文件名（例 PH 2026-12） |
|---|---|---|
| `gmvmax.js` / `gmvmax.bat` | 接口 `gmv-max-raw-export`（按天明细） | `PH MAX 202612 接口.xlsx` |
| `web.js` / `gmvmax-web.bat` | 紫鸟「TK广告-ECO」→ Ads Manager 网页导出（整月合计） | `PH MAX 202612.xlsx` |
| `compare.js` | 两个文件都在时出对照 | `PH MAX 202612 对照.xlsx` |

哪个后跑完，哪个就顺带出对照文件；`node compare.js --month 2026-12` 可单独重出。

**月初自动一起下（0102.904）**：网页版已并入 `tools/review-crawler` 的 `export.bat`——每月 1～15 日运行时，店铺订单、联盟订单下完后接着跑本目录的 `web.js`（上个整月）；16 日起那次只下财务，不跑 GMV Max。单独补跑仍可用 `gmvmax-web.bat`，或 `export.bat --only gmvmax`。

## 接口版

逐个广告户调 Edge Function `gmv-max-raw-export`（format:"json" 分片续跑），把一个整月的 GMV Max 明细（campaign × 商品 SPU × 素材 Post ID × 天）存成 xlsx。**只调接口，不开浏览器、不开紫鸟。**

- 广告户清单：`accounts.json`（站点 → 广告户 ID，ID 用带引号的字符串，防止精度丢失）。
- 登录：运行时读 `../review-crawler/config.json` 的 `ads_auth`（functions_url / publishable_key / account_name / passcode）。密码只放在请求头里，不打印、不写文件。
- 保存位置：`config.json` 的 `exports.orders_dir` 的**上一级**目录下的 `1. GMV MAX素材维度` 文件夹，文件名沿用原手动导出的叫法：网页版 `PH MAX 202612.xlsx`、接口版 `PH MAX 202612 接口.xlsx`、对照 `PH MAX 202612 对照.xlsx`。已有文件跳过（`--force` 覆盖）。
- 本目录的脚本不改 `review-crawler` 里的文件；反过来 `review-crawler/export.mjs` 会调用本目录的 `web.js`（0102.904，负责人 2027-01-02 要求并入）。

## 一次性准备（那台 Windows 电脑）

1. Node.js 20 或更高（review-crawler 已经装过）。
2. 拉最新代码后进本目录装依赖（只装 exceljs）：
   ```bat
   cd 仓库目录\tools\gmvmax-export
   npm install
   ```
3. 权限：`gmv-max-raw-export` 要「投放分析」页面权限（原「GMV Max 日报」，权限键 material-performance；或管理员）。`config.json` 里的账号（默认「评论自动采集」）如果只勾了评论相关权限，会报 `HTTP 403 无权限访问 material-performance`：到 设置 → 账号管理 给它加勾「投放分析」。

## 用法

```bat
node gmvmax.js --plan                          只列计划（站点、广告户ID、文件名、下载/跳过），不请求接口
node gmvmax.js --month 2026-12 --site SG       只跑 SG 的 2026-12
node gmvmax.js                                 上一个整月、全部站点
node gmvmax.js --month 2026-11 --site PH,TH    多个站点用逗号
node gmvmax.js --month 2026-12 --site PH --force   覆盖已有文件
```

`gmvmax.bat` 和 `node gmvmax.js` 参数一样；**双击 = 上一个整月、全部站点**（跑完窗口停住看结果）。

## 规则

1. 接口版：广告户一个一个跑，不并行（网页版可以并行，见下）。
2. 分片：`next_cursor` 不为 null 就原样带回继续请求，直到 null；同一个 cursor 连续两次返回就停止并判失败。
3. 单次请求超时 150 秒；网络错误（含超时）或 HTTP 502 / 503 / 504 / 546 最多重试 3 次（等 5 / 15 / 30 秒）。其他 HTTP 错误（如 400「该广告户没有可用的 TikTok 授权」）不重试。401 / 403（密码或权限）后面的站点不再请求，标「未跑」。
4. xlsx：
   - 「明细」：接口返回的全部字段（列顺序同网页 CSV 导出）；`advertiser_id`、`campaign_id`、`item_group_id`、`item_id` 及所有 `_id` 结尾的列存文本（格式 `@`），日期、名称、币种、账号名也是文本；其他数字样式的值存数字。
   - 「汇总」：站点、广告户、日期、行数、花费、GMV、订单、币种、对账结果、导出时间。
   - 「对账差异」：只有差异时才有。按 campaign_id 汇总明细 cost / gross_revenue，与接口第一片的 `campaign_totals` 比，差额 > 0.01 的 campaign 列在这里。
5. 接口 `errors` 不为空、或中途失败：**不保存正式文件**（先写临时文件，成功才改名），状态「失败」。
6. 0 行：照常保存（只有表头），状态「0 行」，不算失败。没有 `campaign_totals`：保存但对账写「未对账」，不算通过。
7. 最后打印：站点 / 行数 / 花费 / GMV / 对账 / 状态；失败站点给补跑命令，有差异 / 未对账的给 `--force` 重拉命令。花费、GMV 是各广告户自己的币种，不能跨站点相加。
8. 有失败时退出码 1。

## 补跑

结果表下面会打印，例如：

```bat
gmvmax.bat --month 2026-12 --site TH,JP
```

文件在 Excel 里开着会写不进去（提示「文件可能在 Excel 里开着」），关掉后重跑该站点。

## 网页版（web.js）

- 紫鸟环境名、BC ID、等文件最长分钟数在 `web.config.json`；每个站点的 shop_id（页面地址里的 `oec_seller_id`）在 `accounts.json`。
- 页面地址：`https://ads.tiktok.com/i18n/gmv-max/dashboard?aadvid=广告户ID&navigate_from=dashboard&oec_seller_id=shop_id&bc_id=BC ID`。
- 每个站点：打开地址 → 核对页面上有广告户名 → 下方列表 Product GMV Max → 左侧 **Creatives** → 日期设成整月（读回日期框核对）→ **Export → Aggregated** → 等 Export history 里新的「Creative data 开始 - 结束」生成完 → 点它下载。
- 并行（负责人 2027-01-02）：默认 11 个广告户同时跑，都在「TK广告-ECO」同一窗口的不同页签里，每个页签错开 `parallel_stagger_sec` 秒（默认 15）开始；点页面的步骤排队切到前台做，等文件生成时不占前台。`web.config.json` 的 `parallel` 或 `--parallel N` 改同时数，`--parallel 1` = 一个一个跑。别最小化紫鸟窗口。
- 日期框：只认「Campaign list」以下列表区的那个（页面最上面概览区另有一个，改它不影响导出）。列表区的日期框、表格、Export 菜单是网页组件（shadow DOM），脚本按穿透 shadow 的方式找；日期框文字读不到时，靠导出文件名「Creative data 开始 - 结束」核对日期。
- 没数据：列表是空的、Export 一直灰（这个月没跑 GMV Max，如 SG 2026-12）→ 记「0 行」，不下载、不算失败。
- 紫鸟：沿用 review-crawler 的做法（只引用它的代码）。普通模式的紫鸟开着会先关掉，跑完重新打开；`config.json` 的 `ziniao.close_normal` / `reopen_after` 同样生效。`--keep-open` = 跑完不关「TK广告-ECO」窗口。
- 遇到滑动验证会响一声、等人在紫鸟里拖完（最多 `captcha_wait_min` 分钟）。
- 一步失败：截图、页面 HTML、含 shadow 内容的 `.deep.html` 存在本目录 `logs\`，该站点标失败，其他站点照跑。
- 前提：review-crawler 目录已 `npm install`（用它的 playwright-core）、`config.json` 里紫鸟账号已填、「TK广告-ECO」在紫鸟里登录过 Ads Manager。

```bat
node web.js --plan                          列计划和每个站点的页面地址，不开紫鸟
node web.js --month 2026-12 --site SG       只下 SG
node web.js --month 2026-12 --site SG --force   重新下载覆盖
node web.js --month 2026-12 --parallel 1    一个一个跑
```

## 对照口径

- 键 = campaign_id + SPU ID + Post ID；商品卡网页是 Post ID「N/A」、接口是 item_id「-1」，两边按同一个处理。
- 接口按天相加后再比；比 花费、GMV、SKU 订单。差额 > 0.01 列进「按素材差异」，其中差额 ≤ 0.05 且订单一致的标「舍入」（网页每行两位小数），不算差异。
- 网页超过 10 万行会截断（负责人：属正常）：这时合计不可比，「只在接口」的键会注明可能是截断没导出来。
- 对照文件三个 sheet：汇总 / 按campaign / 按素材差异。

## 测试（开发用）

```bash
npm test
```

接口版本地模拟服务器覆盖：分页续 cursor、cursor 重复报错、503 重试、超时重试、400 不重试、401/403 停止后续站点、对账差异 sheet、未对账、errors 不保存、0 行、已有文件跳过、--force、--plan、--month、--site、ID 列读回是文本、口令不出现在输出里。

对照：日期框 / 日历头文字解析、商品卡 N/A ↔ -1、按天求和、差异 / 舍入 / 只在一边、10 万行截断。网页点击步骤没有真页面可测，⚠️ 未实跑。
