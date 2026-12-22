// 跑法：node --experimental-strip-types src/lib/creator360.test.ts
import assert from "node:assert/strict";
import { decodeCsv, parse360, parseCsv } from "./creator360.ts";

// CSV：引号内逗号 / 换行 / 双引号、CRLF、末尾空列、无结尾换行
assert.deepEqual(parseCsv('a,b,c\r\n"x,1","l1\nl2","q""q"\n1,,'), [["a", "b", "c"], ["x,1", "l1\nl2", 'q"q'], ["1", "", ""]]);
assert.deepEqual(parseCsv("a,b\n1,2\n"), [["a", "b"], ["1", "2"]]);
assert.throws(() => parseCsv('a\n"x'), /未闭合/);
assert.equal(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), "a"); // BOM 去掉
assert.equal(decodeCsv(new Uint8Array([0xb5, 0xea, 0xc6, 0xcc])), "店铺"); // GBK

// 新表：一行多店铺
const H = ["灵途达人ID", "平台账号", "店铺", "负责人姓名", "标签", "平台资料更新时间"];
const p = parse360([H,
  ["1", "0.78935", "ARTPHRO.PH | ARTPHRO.Chic", "阿木 | 何莎莎", "PH2 | PH1", "2026-09-09 14:03:51.000000"],
  ["2", "b", "ARTPHRO.PH | ARTPHRO.Chic", "阿木", "", ""],
  ["3", "c", "ARTPHRO.MX | Suerte Joyera | NECLI", "林乐欣 | 黄垚琳", "", ""],
  ["4", "[姓名加载失败]", "ARTPHRO.PH", "阿木", "", ""],
  ["", "", "", "", "", ""],
]);
assert.equal(p.source, 4);
assert.deepEqual(p.badHandles, ["[姓名加载失败]"]);
assert.equal(p.ownerUnknown, 2);
assert.deepEqual(p.rows.map((r) => [r.handle, r.shop, r.owner]), [
  ["0.78935", "ARTPHRO.PH", "阿木"], ["0.78935", "ARTPHRO.Chic", "何莎莎"],
  ["b", "ARTPHRO.PH", "阿木"], ["b", "ARTPHRO.Chic", "阿木"],
  ["c", "ARTPHRO.MX", "林乐欣"], ["c", "Suerte Joyera", ""], ["c", "NECLI", ""],
]);
assert.equal(p.rows[0].tag, "PH2 | PH1");

// 旧表「我的达人」：原样一行一条
const o = parse360([["达人ID", "达人昵称", "归属店铺", "归属负责人", "标签/类目", "最近更新"], ["x", "X", "ARTPHRO.PH", "阿木", "-", "2026-12-01"]]);
assert.deepEqual(o.rows, [{ handle: "x", shop: "ARTPHRO.PH", owner: "阿木", tag: "-", updated: "2026-12-01" }]);

assert.throws(() => parse360([["平台账号", "店铺"], ["a", "b"]]), /缺少列：负责人姓名、标签、平台资料更新时间/);
assert.throws(() => parse360([H, ["1", "a", "s", "o", "", "", "多一列"]]), /第 2 行列数多于表头/);
console.log("ok");
