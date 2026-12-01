// 跑法：deno test supabase/functions/_shared/whitelist-sheet.test.ts
import { parseWlSheet, toSheetCells } from "./whitelist-sheet.ts";

function eq<T>(a: T, b: T, msg = "") {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg} 实际 ${x} ≠ 预期 ${y}`);
}
const staff = new Set(["林丽洪", "阿木"]);

Deno.test("白名单表：正常行、空行、错行、重复行", () => {
  const rows = [
    ["VID", "7556123456789012345", "", "归给", "林丽洪", "2026-10", "", "", "测试", "负责人"],
    [],
    ["达人用户名", "@Kuya_PH", "ph", "不归给", "阿木", "", "", "启用"],
    ["达人昵称", "kuya", "PH", "归给", "张三"],
    ["VID", "123", "", "归给", "林丽洪"],
    ["达人用户名", "kuya_ph", "PH", "不归给", "阿木", "", "", "停用"],
  ];
  const p = parseWlSheet(rows, staff);
  eq(p.valid.length, 2, "有效");
  eq(p.valid[0].match_key, "7556123456789012345");
  eq(p.valid[1].enabled, false, "重复行以后者为准");
  eq(p.valid[1].country, "PH");
  eq(p.notes.map((n) => n.slice(0, 1)), ["✓", "", "✗", "✗", "✗", "停"]);
  eq(p.errors.map((e) => e.line), [5, 6]);
});

Deno.test("白名单表：写回 A–J 往返一致", () => {
  const r = parseWlSheet([["达人昵称", "Kuya", "TH", "不归给", "阿木", "202610", "2026-12", "停用", "x", "y"]], staff).valid[0];
  eq(toSheetCells(r), ["达人昵称", "Kuya", "TH", "不归给", "阿木", "2026-10", "2026-12", "停用", "x", "y"]);
});

Deno.test("白名单表：任何人只能配不归给", () => {
  const p = parseWlSheet([["VID", "7556123456789012345", "", "不归给", "任何人"], ["VID", "7556123456789012346", "", "归给", "任何人"]], staff);
  eq([p.valid.length, p.errors.length], [1, 1]);
});
