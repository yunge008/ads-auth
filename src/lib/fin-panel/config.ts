// 飞书配置解析：默认配置表、广告费、其他费用（仓储、税筹）。规则同 finance-order default-config.ts 与 api/feishu-proxy.ts。
import { findCol, parseTable1, type ProductInfo } from "./spu-match";
import type { FeishuTables, SiteParam } from "./types";

export const CN_RATE_FALLBACK = 6.8;
const KNOWN = new Set(["MX-AR", "MX-NE", "MX-SJ", "PHL", "PH2", "MY", "TH", "SG", "VN", "PH", "JP", "BR", "US"]);
/** 包装 SPU：商品信息表里不是 AR/NE 开头的行；默认勾选名单与 finance-order 一致 */
const PKG_WHITELIST = new Set(["B1", "B2", "B3", "B4", "B4-VN", "B2-VN", "BC8"]);
const FIXED_PKG: Record<string, string> = {
  "MX-AR": "B3", "MX-NE": "B1", "MX-SJ": "B3", PHL: "B2", PH2: "B2", MY: "B4", TH: "B2", SG: "B4", VN: "B4", PH: "B2", JP: "B4", US: "B3", BR: "B3",
};

/** 飞书单元格取文字（富文本数组 / 公式对象 / 普通值） */
export function cellText(v: unknown): string {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(cellText).join("").trim();
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return cellText(o.text ?? o.value ?? "");
  }
  return String(v).trim();
}
const toNum = (v: unknown): number => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const n = parseFloat(cellText(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const splitList = (v: unknown): string[] => cellText(v).split(/[,，;；/\n]+/).map((s) => s.trim()).filter(Boolean);

export type PanelConfig = {
  products: ProductInfo[];
  /** 商品信息表里成本为空、按未登记处理的 SKU */
  blankCost: string[];
  packSpus: Set<string>;
  params: Record<string, SiteParam>;
  cnRate: number;
  adCost: Map<string, number>;
  storage: Map<string, number>;
  tax: Map<string, number>;
};

function parseAdCost(data: unknown[][]): Map<string, number> {
  const out = new Map<string, number>();
  const head = data[1] ?? [];
  const cols: Array<[number, string]> = [];
  for (let i = 4; i < head.length; i++) {
    const code = cellText(head[i]);
    if (code.includes("非直播")) break;
    if (code) cols.push([i, code.toUpperCase()]);
  }
  let ym = "";
  for (const r of data.slice(2)) {
    const a = cellText(r?.[0]);
    if (a) {
      const m = a.match(/(20\d{2})\D*([01]?\d)/);
      ym = m ? `${m[1]}-${String(Math.max(1, Math.min(12, Number(m[2])))).padStart(2, "0")}` : a;
    }
    if (!ym || cellText(r?.[2]) !== "总计") continue;
    for (const [i, code] of cols) {
      if (!KNOWN.has(code)) continue;
      const n = typeof r[i] === "number" ? (r[i] as number) : parseFloat(cellText(r[i]).replace(/,/g, ""));
      if (Number.isFinite(n)) out.set(`${ym}__${code}`, (out.get(`${ym}__${code}`) ?? 0) + n);
    }
  }
  return out;
}

function parseOtherFees(data: unknown[][]): { storage: Map<string, number>; tax: Map<string, number> } {
  const storage = new Map<string, number>(), tax = new Map<string, number>();
  const cols: Array<[number, string]> = [];
  (data[1] ?? []).forEach((v, i) => { const c = cellText(v).toUpperCase(); if (i >= 2 && c) cols.push([i, c]); });
  let ym = "";
  for (const r of data.slice(2)) {
    const a = cellText(r?.[0]);
    if (a) {
      const d = a.replace(/\.0+$/, "").replace(/\D/g, "");
      ym = /^20\d{2}(0[1-9]|1[0-2])$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4)}` : "";
    }
    const cat = cellText(r?.[1]).replace(/\s/g, "").toUpperCase();
    const m = ["TK仓储费", "TK仓储", "TK"].includes(cat) ? storage : ["TK税筹", "TK税筹费"].includes(cat) ? tax : null;
    if (!ym || !m) continue;
    for (const [i, code] of cols) {
      const n = typeof r[i] === "number" ? (r[i] as number) : parseFloat(cellText(r[i]).replace(/,/g, ""));
      if (Number.isFinite(n)) m.set(`${ym}__${code}`, (m.get(`${ym}__${code}`) ?? 0) + n);
    }
  }
  return { storage, tax };
}

export function parseConfig(t: FeishuTables): PanelConfig {
  const blankCost: string[] = [];
  const products = parseTable1(t.products, blankCost);
  const packs = products.filter((p) => !/^(AR|NE)/i.test(p.spu) && PKG_WHITELIST.has(p.spu));
  const packByCode = new Map(packs.map((p) => [p.spu.toUpperCase(), p]));

  const h = t.config[0] ?? [];
  const c = {
    country: findCol(h, ["地区", "国家"]), pkg: findCol(h, ["默认包装"]), rate: findCol(h, ["汇率 美元/本币", "汇率"]),
    head: findCol(h, ["头程成本 RMB/件", "头程 RMB/件", "头程"]), overs: findCol(h, ["海外仓操作费 RMB/件", "海外仓 RMB/件", "海外仓操作费"]),
    dom: findCol(h, ["国内操作费 RMB/件", "操作费 RMB/件", "国内操作费"]), oversWh: findCol(h, ["海外仓名称", "海外仓"]), domWh: findCol(h, ["国内仓名称", "国内仓"]),
  };
  if (c.country < 0 || c.rate < 0) throw new Error("飞书「默认配置表」找不到 国家 / 汇率 列");
  const at = (r: unknown[], i: number) => (i >= 0 ? r[i] : undefined);
  const params: Record<string, SiteParam> = {};
  let cnRate = CN_RATE_FALLBACK;
  for (const r of t.config.slice(1)) {
    const site = cellText(at(r, c.country)).toUpperCase();
    if (!site) continue;
    if (site === "CN") { cnRate = toNum(at(r, c.rate)) || CN_RATE_FALLBACK; continue; }
    const cfgPkg = cellText(at(r, c.pkg));
    const fixed = FIXED_PKG[site] ?? "";
    const pkgSpu = packByCode.has(fixed) ? fixed : packByCode.has(cfgPkg.toUpperCase()) ? cfgPkg : (packs[0]?.spu ?? "");
    params[site] = {
      rate: toNum(at(r, c.rate)), headRmb: toNum(at(r, c.head)), oversFee: toNum(at(r, c.overs)), domesticFee: toNum(at(r, c.dom)),
      pkgSpu, pkgCost: packByCode.get(pkgSpu.toUpperCase())?.cost ?? 0, oversWh: splitList(at(r, c.oversWh)), domesticWh: splitList(at(r, c.domWh)),
    };
  }
  return {
    products, blankCost, packSpus: new Set(packs.map((p) => p.spu.toUpperCase())), params, cnRate,
    adCost: parseAdCost(t.adCost), ...parseOtherFees(t.otherFees),
  };
}
