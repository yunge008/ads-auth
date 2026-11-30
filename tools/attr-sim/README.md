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
- 第 5 个参数 = 判定站点负责人用的日期（asOfDate），重放某晚快照时填那天。
- 结论记录在 `docs/AUTO_DATA_PLAN.md` 第二节「阶段 A+」。
