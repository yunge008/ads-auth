# 投放分析（`/material-performance`，tab key `material-performance`）

0102.867，负责人 2027-01-02。取代 GMV Max 日报；监控规则页不动。参考 yunge008/gmvmax-analysis，但数据走本库 `co_daily`，不上传 Excel。

## 页面
- 概览：每日图 + 站点表（花费 / GMV 切换，ROI 固定，右侧 GMV 走势），不分页。
- 广告组：全部 / ROI 过低 / 建议拆分，展开看组内商品。
- 素材表现：全部素材（默认，GMV 倒序）/ 需要授权 / 待加热 / ROI 过低；搜 VID、达人、状态、SKU，词之间空格 = 同时满足。
- 门槛按登录账号存 `ad_prefs`；默认值在 `src/lib/ad-analysis.ts` `DEFAULT_LIMITS`。

## 口径
- 来源 `co_daily`（GMV Max 报表，含自然单），金额 USD，日期 = 广告户时区；默认近 7 天到昨天。
- ROI = GMV ÷ 花费；花费占比 = 单品花费 ÷ 组花费。
- 状态 = `co_vid_status` 最近一次返回值：投放中 / 学习中 / 排队中 / 未投放 / 不活跃 / 需要授权 / 不可用 / 已拒绝 / 已排除；未知 = 接口没返回。
- 例：某素材 7 天 6 单、花费 $5.2、GMV $21 → ROI 4.0，满足 单 ≥5、花费 ≥5、ROI ≥3 → 进「待加热」。

## 减轻数据库压力
- `ad_analysis(起, 止)` 一次扫描给三个 TAB 用，结果缓存到 `co_payload_cache`（site_key = `#ad`），达人出单有新同步才重算；浏览器再留 10 分钟。切站点 / 分组 / 门槛 / 搜索不查库。
- 封面、头像、预览与达人出单共用 `src/components/VideoMedia.tsx`，只取当前页显示的 VID，不入库。

## 飞书「素材重新授权」
- pg_cron `ad-auth-sheet`，新加坡 08:13，近 7 天到昨天，固定用默认门槛（单 ≥2、花费 ≥0），不随个人门槛变。
- 只写 A:J；K 进度、L 反馈日期与右侧 P:W 旧表不碰；表头不符即停写并发飞书群。
- 新 VID 接在最后；已有 VID 只更新 G 状态；「登记时间」「反馈日期」较晚的一个超过 30 天、仍命中条件 → 另加一行，否则不加（不看进度）。例：12-01 登记、没反馈，01-02 仍需授权 → 加；12-20 有反馈 → 不加。
- I 负责人 = 归因归属，判不出写站点当前负责人；H 授权类型接口没有，只有官方账号能填。
- 试算不写表：POST `/api/public/hooks/ad-analysis`，带 `x-cron-key`，`{"dry_run":true}`。

## 回退
- 停飞书：`select cron.unschedule('ad-auth-sheet');`
- 回旧日报：revert 本次提交；Edge Function `gmv-max-daily` 与其 SQL 都还在线。
- 删表和函数的语句在 `20270102140000_ad_analysis.sql` 文件头。
