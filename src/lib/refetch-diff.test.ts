// 跑法：node --experimental-strip-types src/lib/refetch-diff.test.ts（数字取自 2026-11 三次重抓的真实记录）
import assert from "node:assert/strict";
import { changedSites, type Fetched } from "./refetch-diff.ts";

const r = (country: string, day: string, gmv_usd: number, cost_usd: number, video_rows_without_identity: number): Fetched => ({ country, updated_at: `${day}T19:50:00.1+00:00`, detail: { build: { gmv_usd, cost_usd, video_rows_without_identity } } });
const d1 = [r("MX-AR", "2026-11-30", 28234.16, 9577.2, 23), r("JP", "2026-11-30", 10671.65, 3771.29, 0)];
const d2 = [r("MX-AR", "2026-12-01", 29047.68, 9826.15, 5), r("JP", "2026-12-01", 10671.65, 3771.29, 0)];
const d3 = [r("MX-AR", "2026-12-02", 29047.68, 9826.15, 0), r("JP", "2026-12-02", 10671.65, 3771.29, 0)];
const s1 = "2026-11-30T23:00:10Z", s2 = "2026-12-02T00:20:00Z";
assert.deepEqual(changedSites([...d1, ...d2], s1), ["MX-AR"]); // 2 号：墨西哥补上最后半天 → 重算
assert.deepEqual(changedSites([...d1, ...d2, ...d3], s2), ["MX-AR"]); // 金额相同但补到 5 个达人名 → 重算
assert.deepEqual(changedSites([...d1, ...d2, d3[1], r("MX-AR", "2026-12-04", 29047.68, 9826.15, 5)], s2), []); // 完全一致 → 不重算
assert.deepEqual(changedSites([...d1, ...d2], s2), []); // 之后没有新抓到的
assert.deepEqual(changedSites(d1, "2026-11-30T00:00:00Z"), ["JP", "MX-AR"]); // 快照时还没有数据 → 重算
console.log("refetch-diff ok");
