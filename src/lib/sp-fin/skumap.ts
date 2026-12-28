// SKU → 成本匹配，与 skill scripts/skumap.py 逐条一致（改一边要同步另一边）
import { cellText } from "@/lib/fin-panel/config";

const COMP = /^(AR|NE)(\d{3,4})(.*)$/;
const PKG = /^B\d+([-A-Z0-9]*)$/;
const ENG = /^(.*?)(-\d*K)$/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cmp = (a: (number | string)[], b: (number | string)[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};
const minBy = (keys: string[], score: (k: string) => (number | string)[]) => keys.map((k) => ({ k, s: score(k) })).sort((a, b) => cmp(a.s, b.s))[0].k;

export type CostMap = Map<string, number>;
/** 商品信息表 A:B → SKU 成本；同 SKU 取第一条，成本空 = 没登记 */
export function costMap(products: unknown[][]): CostMap {
  const out: CostMap = new Map();
  for (const r of products.slice(1)) {
    const k = cellText(r?.[0]).toUpperCase(), c = cellText(r?.[1]);
    if (!k || !c || out.has(k)) continue;
    const n = Number(c.replace(/,/g, ""));
    if (Number.isFinite(n)) out.set(k, n);
  }
  return out;
}

function mapToken(t: string, cost: CostMap): [string, string] {
  if (cost.has(t)) return [t, "精确"];
  const m = COMP.exec(t);
  if (!m) return ["AR000", "默认AR000(无法解析)"];
  const pre = m[1] + m[2];
  let rest = m[3], eng = "";
  if (rest && /[A-Za-z]/.test(rest[0])) rest = "-" + rest;
  const me = ENG.exec(rest);
  if (me) { rest = me[1]; eng = me[2]; }
  if (cost.has(pre + rest + eng)) return [pre + rest + eng, "精确(规范化)"];
  const keys = [...cost.keys()];
  const style = keys.filter((k) => { const c = !k.includes("+") && COMP.exec(k); return c && c[1] + c[2] === pre; });
  if (!style.length) return ["AR000", "默认AR000(款号不在成本表)"];
  const ms = /^-([A-Z])(\d*)$/.exec(rest);
  if (ms) {
    const base = `${pre}-${ms[1]}`, sz = ms[2];
    if (sz) {
      const re = new RegExp(`^${esc(base)}(\\d+)${esc(eng)}$`), c = keys.filter((k) => re.test(k));
      if (c.length) return [minBy(c, (k) => { const n = Number(re.exec(k)![1]); return [Math.abs(n - Number(sz)), -n, k]; }), "退化-同系列其他尺码"];
    }
    for (const k of [base + eng, base]) if (cost.has(k)) return [k, "退化-系列"];
  }
  const mv = /^-(\d+)$/.exec(rest);
  if (mv || rest === "") for (const k of [pre + eng, pre]) if (cost.has(k)) return [k, "退化-款号"];
  if (mv) for (const e of [eng, ""]) {
    const re = new RegExp(`^${pre}-\\d+${esc(e)}$`), c = keys.filter((k) => re.test(k)).sort();
    if (c.length) return [c[0], "退化-同款其他变体"];
  }
  if (cost.has(pre)) return [pre, "退化-款号"];
  // 同款号任意：颜色一致 → 尺码最接近 → 刻字状态一致 → 键短 → 字典序
  const tc = /^-?([A-Z])/.exec(rest)?.[1], tn = rest.match(/\d+/g), tl = tn ? Number(tn[tn.length - 1]) : null;
  return [minBy(style, (k) => {
    let r = COMP.exec(k)![3];
    if (r.startsWith("-")) r = r.slice(1);
    const ke = /-\d*K$/.test(k);
    r = r.replace(/-\d*K$/, "");
    const c = /^([A-Z])/.exec(r)?.[1], ns = (r.match(/\d+/g) ?? []).map(Number);
    return [tc == null || c === tc ? 0 : 1, tl == null ? 0 : ns.length ? Math.min(...ns.map((n) => Math.abs(n - tl))) : 999, ke === !!eng ? 0 : 1, k.length, k];
  }), "退化-同款号任意"];
}

export type SkuUnit = { sku: string; /** 产品成本/件 */ prod: number; /** 包装成本/件 */ pkg: number; /** 成本表没有该款号 */ missing: boolean; eng: boolean; how: string; keys: string[] };
/** 默认包装：没写 B 系列的 SKU 用它 */
export const DEFAULT_PKG = "B2";

export function skuUnit(raw: string, cost: CostMap): SkuUnit {
  const sku = raw.trim().toUpperCase();
  const toks = sku.split("+").map((x) => x.trim()).filter(Boolean);
  const pkg = toks.filter((x) => PKG.test(x)), prod = toks.filter((x) => !PKG.test(x));
  const joined = prod.join("+");
  const maps: [string, string][] = prod.length > 1 && cost.has(joined) ? [[joined, "组合整体精确"]] : prod.map((t) => mapToken(t, cost));
  const dp = cost.get(DEFAULT_PKG) ?? 0;
  const pk = pkg.map((p) => (cost.has(p) ? p : /^(B\d+)/.exec(p)![1])).map((p) => (cost.has(p) ? p : DEFAULT_PKG));
  return {
    sku, eng: prod.some((x) => /-\d*K$/.test(x)), missing: maps.some(([, h]) => h.startsWith("默认AR000")),
    prod: maps.reduce((a, [k]) => a + (cost.get(k) ?? 0), 0), pkg: pk.length ? pk.reduce((a, p) => a + (cost.get(p) ?? 0), 0) : dp,
    how: [...new Set(maps.map(([, h]) => h))].join("、"), keys: [...maps.map(([k]) => k), ...(pk.length ? pk : [DEFAULT_PKG])],
  };
}

const ENG_OK = /engrav|แกะสลัก/i, ENG_NO = /^\s*(no\s+engrav|ไม่มีการแกะสลัก|ไม่)/i;
/** 变体名写明刻字 */
export const variationEngraved = (name: string) => name.split(/[,，]/).some((t) => ENG_OK.test(t) && !ENG_NO.test(t.trim()));
