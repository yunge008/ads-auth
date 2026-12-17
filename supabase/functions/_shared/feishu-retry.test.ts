// 飞书读取的瞬时错误判断（1217.660）。跑法：deno test supabase/functions/_shared/feishu-retry.test.ts
// 或 node --experimental-strip-types supabase/functions/_shared/feishu-retry.test.ts
import assert from "node:assert/strict";
import { isTransientFeishuError, readRange } from "./feishu.ts";

assert.equal(isTransientFeishuError(undefined, "check app tenant fail"), true); // 12-17 建联表刷新报错原文
assert.equal(isTransientFeishuError(99991400, "request trigger frequency limit"), true);
assert.equal(isTransientFeishuError(90235, "Data not ready, please retry later"), true);
// 权限 / 表不存在这类不重试
assert.equal(isTransientFeishuError(91403, "Forbidden"), false);
assert.equal(isTransientFeishuError(90215, "sheetId not found"), false);

// readRange：某一块第一次报 check app tenant fail，退避 1 秒后重试成功，整次读取不失败
let n = 0; // 真实 code 未记录（Lovable 只透出 msg），mock 里随便给一个非 0
globalThis.fetch = (async () => {
  n++;
  const body = n === 1 ? { code: 1, msg: "check app tenant fail" } : { code: 0, data: { valueRange: { values: [["a", "b"]] } } };
  return new Response(JSON.stringify(body));
}) as typeof fetch;
assert.deepEqual(await readRange("t", "ss", "rXXQMG!A1003:D1003"), [["a", "b"]]);
assert.equal(n, 2);
// 不可重试的错误：报错带上 code，便于以后排查
globalThis.fetch = (async () => new Response(JSON.stringify({ code: 91403, msg: "Forbidden" }))) as typeof fetch;
await assert.rejects(readRange("t", "ss", "x!A1:B1"), /Forbidden（code 91403）/);
console.log("feishu-retry.test 通过");
