# GMV Max 明细按月导出（gmvmax-export）

逐个广告户调 Edge Function `gmv-max-raw-export`（format:"json" 分片续跑），把一个整月的 GMV Max 明细（campaign × 商品组 × 商品 × 天）存成 xlsx。**只调接口，不开浏览器、不开紫鸟。**

- 广告户清单：`accounts.json`（站点 → 广告户 ID，ID 用带引号的字符串，防止精度丢失）。
- 登录：运行时读 `../review-crawler/config.json` 的 `ads_auth`（functions_url / publishable_key / account_name / passcode）。密码只放在请求头里，不打印、不写文件。
- 保存位置：`config.json` 的 `exports.orders_dir` 的**上一级**目录下的 `GMV MAX` 文件夹，文件名如 `PH GMVMAX 261201-261231 7708595969667153926.xlsx`。已有文件跳过（`--force` 覆盖）。
- 不改 `review-crawler` 里的任何文件。

## 一次性准备（那台 Windows 电脑）

1. Node.js 20 或更高（review-crawler 已经装过）。
2. 拉最新代码后进本目录装依赖（只装 exceljs）：
   ```bat
   cd 仓库目录\tools\gmvmax-export
   npm install
   ```
3. 权限：`gmv-max-raw-export` 要「GMV Max 日报」页面权限（或管理员）。`config.json` 里的账号（默认「评论自动采集」）如果只勾了评论相关权限，会报 `HTTP 403 无权限访问 material-performance`：到 设置 → 账号管理 给它加勾「GMV Max 日报」。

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

1. 广告户一个一个跑，不并行。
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

## 测试（开发用）

```bash
npm test
```

本地模拟服务器覆盖：分页续 cursor、cursor 重复报错、503 重试、超时重试、400 不重试、401/403 停止后续站点、对账差异 sheet、未对账、errors 不保存、0 行、已有文件跳过、--force、--plan、--month、--site、ID 列读回是文本、口令不出现在输出里。
