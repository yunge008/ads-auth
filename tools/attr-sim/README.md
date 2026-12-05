# 归因本地试算（只读）

用线上快照逐行结果 + 当前登记数据，在本地重放归因引擎 `supabase/functions/_shared/attribution.ts`（与线上同一份代码），
再把达人名/发布时间换成接口口径重判，比较各 BD 的变化。全程只读（AI 只读通道 `rpc/ai_db_query`），不写库、不调 TikTok。

```bash
cd /tmp/x   # 任意空目录，输出文件写在当前目录
python3 <repo>/tools/attr-sim/pull_ctx.py                      # 登记上下文 → ctx.json
python3 <repo>/tools/attr-sim/pull_rows.py <run_id> rows_08.json # 某月 READY 快照逐行结果（约 2.5 分钟/25 万行）
python3 <repo>/tools/attr-sim/pull_ident.py                    # 探测批次里的 handle / 接口发布时间 → ident_YYYY-MM.json
node --experimental-strip-types <repo>/tools/attr-sim/sim.mts rows_08.json ctx.json base_08.json - 2026-11-28
node --experimental-strip-types <repo>/tools/attr-sim/sim.mts rows_08.json ctx.json api_08.json ident_2026-08.json 2026-11-28
python3 <repo>/tools/attr-sim/cmp.py base_08.json                 # 基线复现：与线上快照逐键对比
python3 <repo>/tools/attr-sim/cmp2.py base_08.json api_08.json    # 接口口径：各 BD 变化
```

- `ONLY=name` / `ONLY=time`：只换达人名 / 只换发布时间。
- `HF=1`：handle 先查用户名键（HANDLE）再查昵称键；`MAP=1`：handle 查不到归属/别名/登记时间线时，用同一 VID 的导出昵称对照（只在对照昵称指向唯一一人时映射）。阶段 B 推荐口径 = `HF=1 MAP=1`。
- `recon_summary.py [起始时间SQL]`：汇总「接口对账」批次报告（每站点×月取最后一批）。
- 第 5 个参数 = 判定站点负责人用的日期（asOfDate），重放某晚快照时填那天。
- 结论记录在 `docs/AUTO_DATA_PLAN.md` 第二节「阶段 A+」。

## 用线上真实引擎代码重放某月（1205.568，接口来源切换前后对比）

`shim.mts` 把 supabase-js 查询链翻成 SQL 走 AI 只读通道，所以 `loadAttrContext` / `attributeRows` / `pairResults` 用的是仓库里的原代码，不是 sim.mts 的简化版。

```bash
cd /tmp/x
python3 <repo>/tools/attr-sim/pull_uploads_tot.py 2026-11   # tot.json：该月每份上传（excel/api）合计
python3 <repo>/tools/attr-sim/pull_uploads_keys.py          # keys.json：每份上传的逐键金额
python3 <repo>/tools/attr-sim/pull_uploads_byup.py          # byup.json：按上传 id（mapApiHandles 用，避开 3 秒超时）
python3 <repo>/tools/attr-sim/recon_keys.py                 # 接口 vs Excel 逐键对账（D3）
export NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=~/.ccr/ca-bundle.crt
node --experimental-strip-types <repo>/tools/attr-sim/replay.mts excel base.json   # 现状：Excel 来源
node --experimental-strip-types <repo>/tools/attr-sim/replay.mts api api.json      # 切换后：接口来源（STANDBY 当 READY）
python3 <repo>/tools/attr-sim/replay_diff.py; python3 <repo>/tools/attr-sim/replay_moves.py
```
每遍约 2～3 分钟（读登记上下文）。全程只读。
