// 跑法：deno test supabase/functions/_shared/skuSearch.test.ts（或 bun test）
import { skuMatchesAny } from "./skuSearch.ts";

const g = globalThis as unknown as { Deno?: { test: (n: string, f: () => void) => void } };
// deno-lint-ignore no-explicit-any
const test: (n: string, f: () => void) => void = g.Deno?.test ?? (await import("bun:test" as any)).test;

function check(query: string, yes: string[], no: string[]) {
  for (const s of yes) if (!skuMatchesAny(s, [query])) throw new Error(`${query} 应命中 ${s}`);
  for (const s of no) if (skuMatchesAny(s, [query])) throw new Error(`${query} 不应命中 ${s}`);
}

test("款号带规格：只认该规格，可带 -K / -2K", () => {
  check(
    "807-1",
    ["807-1", "807-1-K", "807-1-k", "807-1-2K", "AR807-1", "807-1-K+369-1", "369-1、807-1"],
    ["807-2-K", "807-K", "807", "807-10", "807-12K", "1807-1", "369-1+369-2-K", "1121-1", "804-1-K", "138B-1", "1119-1", "807-1-A"],
  );
  check("807-1-k", ["807-1-K"], ["807-1", "807-1-2K"]);
  check("333-B", ["333-B", "333B", "AR333-B-K", "333B-2K"], ["333-A", "333", "333-B1", "333-B-1"]);
});

test("只输款号 / 只输字母：沿用原规则", () => {
  check("333", ["333-A", "AR333", "333+311"], ["3331", "3331-A", "AR3331"]);
  check("AR333", ["333-A"], ["3331"]);
  check("b", ["333-B", "418B+1"], ["333-A"]);
});

test("带 + 的组合：每段都要命中，不分先后", () => {
  check("369-1+369-2", ["369-1+369-2-K", "369-2-K+369-1-K"], ["369-1-K", "807-1"]);
});
