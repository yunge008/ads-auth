// 飞书「汇总数据回写」A:BG 行构建：每个 国家×月份 一主行（TTS1，USD）+ 一副行（TTS2，占比 / 本币）。
// 公式逐列同 finance-order buildSummaryWritebackPayload；每格同时给出公式（写飞书）与数值（页面、Excel 直接显示）。
import { cellText } from "./config";
import { isFixedDomestic, platformFee, whHit } from "./compute";
import type { Row, SiteParam } from "./types";

/** 这个月之前是历史月份：飞书为准，不回写（负责人 12-24 定） */
export const WRITEBACK_FROM = "2026-08";
export const HIST_TIP = "历史数据按飞书为准";
export const canWriteback = (ym: string): boolean => ym >= WRITEBACK_FROM;

export type Cell = { v: number | string; f?: string };
export type Layout = { whStart: number; wh: string[]; g3: number; dup: number };

const DEFAULT_WH = [
  "ARTPHRO.PH", "ARTPHRO.PH Local", "泰国仓库", "taiguo-xincangku", "ARTPHRO.VN",
  "TCHT-NY2,\nTCHT-NY3", "XRZ", "PRO -3cang", "K Warehouse", "ARTPHRO.MY",
];
export const DEFAULT_LAYOUT: Layout = { whStart: 41, wh: DEFAULT_WH, g3: 51, dup: 58 };
/** AL / AM 直播GMV、直播广告金：人工维护，回写不碰 */
export const MANUAL_COLS = [37, 38];
export const COL_AN = 39;

export const colName = (i: number): string =>
  i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26));

/** 从飞书第 3、4 行定位仓库列与 3 组列；仓库名取第 3 行 */
export function parseLayout(rows: unknown[][]): Layout {
  const r3 = (rows[0] ?? []).map(cellText);
  const r4 = (rows[1] ?? []).map((v) => cellText(v).replace(/\s/g, ""));
  const dom = r4.indexOf("国内仓");
  const g3 = dom < 0 ? -1 : r4.indexOf("订单量", dom + 1);
  if (dom !== 40 || g3 <= dom) {
    throw new Error(
      `飞书「汇总数据回写」第 4 行布局变了：国内仓应在 AO 列（现在 ${dom < 0 ? "没找到" : colName(dom)}），3 组「订单量」${g3 < 0 ? "没找到" : "在 " + colName(g3)}`,
    );
  }
  const dup = r4.findIndex((h, i) => i > g3 && h.includes("重复提示"));
  return { whStart: dom + 1, wh: r3.slice(dom + 1, g3), g3, dup: dup < 0 ? g3 + 7 : dup };
}

const normName = (v: string) => v.replace(/\u200b/g, "").replace(/\s+/g, " ").trim().toLowerCase();
export function whHeaderHit(header: string, wh: string): boolean {
  const w = normName(wh);
  return normName(header) === w || header.split(/[,，\n]+/).map(normName).filter(Boolean).includes(w);
}

/** 有件数但表里没有对应列的海外仓：回写前必须先在飞书插入列 */
export function missingWarehouses(rows: Row[], layout: Layout, params: Record<string, SiteParam>) {
  const out: Array<{ country: string; ym: string; wh: string; units: number }> = [];
  for (const r of rows) {
    for (const [wh, units] of Object.entries(r.o_byWh)) {
      if (!units || wh === "未知" || isFixedDomestic(wh) || whHit(wh, params[r.country]?.domesticWh ?? [])) continue;
      if (!layout.wh.some((h) => whHeaderHit(h, wh))) out.push({ country: r.country, ym: r.ym, wh, units });
    }
  }
  return out;
}

const n2 = (v: number, d = 2) => (Number.isFinite(v) ? Number(v.toFixed(d)) : 0);
const div = (a: number, b: number) => (b ? a / b : 0);
const E: Cell = { v: "" };
const DASH: Cell = { v: "-" };
const fx = (v: number | string, f: string): Cell => ({ v, f });

/** 广告费用接口花费时，副行占比前加的字样 */
export const EST = "预估";
export const estText = (ratio: number) => `${EST} ${(ratio * 100).toFixed(2)}%`;

/** n = 主行在表里的行号（副行 = n+1） */
export function buildPair(r: Row, layout: Layout, param: SiteParam | undefined, n: number): [Cell[], Cell[]] {
  const s = n + 1;
  const { fees } = r;
  const an = n2(r.rate), ans = n2(r.cnRate);
  const whLast = colName(layout.whStart + layout.wh.length - 1);
  const g = (i: number) => colName(layout.g3 + i);
  const hasF = fees.gmv != null && fees.settlement != null;
  const hasS = r.o_effective > 0;
  const M: Cell[] = [{ v: r.ym }, { v: r.country }, { v: "TTS1" }];
  const S: Cell[] = [{ v: r.ym }, { v: r.country }, { v: "TTS2" }];
  const num = (i: number) => (typeof M[i]?.v === "number" ? (M[i].v as number) : 0);
  const put = (m: Cell, sub: Cell) => { M.push(m); S.push(sub); };
  /** 本币 → =本币/AN；在飞书改汇率后自动重算 */
  const usd = (local: number) => fx(an ? n2(local) / an : "", `=IF(AN${n}=0,"",${n2(local)}/AN${n})`);
  const ofGmv = (i: number) => fx(div(num(i), num(3)), `=IF(D${n}=0,0,${colName(i)}${n}/D${n})`);
  const ofGmvRmb = (i: number) => fx(num(3) ? div(num(i), ans) / num(3) : 0, `=IF(D${n}=0,0,(${colName(i)}${n}/AN${s})/D${n})`);
  const money = (v: number | undefined) => {
    if (v == null) return put(DASH, DASH);
    const i = M.length;
    M.push(usd(v));
    S.push(ofGmv(i));
  };
  const base = r.o_orders - r.o_sample;
  const count = (v: number) => {
    const i = M.length;
    M.push({ v });
    S.push(fx(div(v, base), `=IF(AC${n}-AF${n}=0,0,${colName(i)}${n}/(AC${n}-AF${n}))`));
  };

  // D:F 财务GMV / 退款 / 回款
  money(fees.gmv);
  money(fees.refund);
  money(fees.settlement);
  // G H 依赖后面的列，最后回填
  const gi = M.length;
  put(E, E);
  put(E, E);
  // I 广告费 · J 财务ROI · K = I
  put(r.adCost == null ? E : { v: r.adCost }, r.adEst
    ? fx(estText(div(r.adCost ?? 0, num(3))), `="${EST} "&TEXT(IF(D${n}=0,0,I${n}/D${n}),"0.00%")`)
    : fx(div(r.adCost ?? 0, num(3)), `=IF(D${n}=0,0,I${n}/D${n})`));
  put(hasF ? fx(div(num(3), num(8)), `=IF(SUM(I${n})=0,0,D${n}/SUM(I${n}))`) : DASH, E);
  put(fx(r.adCost ?? "", `=I${n}`), E);
  // L 产品+包装+操作 · M 头程 · N 海外仓代发（负 RMB）
  const parts = [r.f_product, r.f_pkg, r.f_op].map((v) => n2(Math.abs(v)));
  M.push(fx(-(parts[0] + parts[1] + parts[2]), `=-(${parts.join("+")})`));
  S.push(ofGmvRmb(11));
  for (const cost of [r.s_head, r.s_overs]) {
    const i = M.length;
    const unit = r.s_oversUnits > 0 ? n2(cost / r.s_oversUnits, 4) : 0;
    M.push(fx(-r.s_oversUnits * unit, `=-${r.s_oversUnits}*${unit}`));
    S.push(ofGmvRmb(i));
  }
  // O 海外仓储费（负 USD）· P 税筹（负 RMB）
  if (r.storageLocal == null) put(E, E);
  else {
    M.push(fx(an ? -n2(r.storageLocal) / an : "", `=IF(AN${n}=0,"",-${n2(r.storageLocal)}/AN${n})`));
    S.push(ofGmv(14));
  }
  if (r.taxRmb == null) put(E, E);
  else {
    M.push({ v: -n2(r.taxRmb) });
    S.push(ofGmvRmb(15));
  }
  // Q:X 8 项平台费用
  money(platformFee(fees, r.country));
  money(fees.importTax);
  money(fees.affiliateCommission);
  money(fees.affiliateAdsCommission);
  money(fees.affiliatePartnerCommission);
  money(fees.sfpServiceFee);
  money(fees.shippingFee);
  money(fees.platformCompensation);
  // Y 销售GMV · Z 订单毛利 · AA 毛利率 · AB ROI
  put(hasS ? usd(r.o_gmv) : DASH, E);
  const Y = num(24), I = num(8);
  const net = num(14) - I + 0.045 * I;
  const netF = `SUM(O${n},-I${n},0.045*I${n})`;
  const cost = n2(r.o_productOp + r.o_head + r.o_overs);
  let qx = 0;
  for (let i = 16; i < 24; i++) qx += num(i);
  const Z = Y * (1 - r.o_cancelRate - r.o_refundRate) + div(num(15) - cost, ans) + qx + net;
  put(hasS ? fx(Z, `=Y${n}*(1-AG${s}-AI${s})+SUM(P${n},-${cost})/AN${s}+SUM(Q${n}:X${n})+${netF}`) : DASH, E);
  put(hasS ? fx(div(Z, Y), `=IF(Y${n}=0,0,Z${n}/Y${n})`) : DASH, E);
  const roi = div(Y, I);
  put(hasS ? fx(roi, `=IF(SUM(I${n})=0,0,Y${n}/SUM(I${n}))`) : DASH, hasS ? fx(div(1, roi), `=IF(AB${n}=0,0,1/AB${n})`) : DASH);
  // AC:AK 订单指标
  put({ v: r.o_orders }, fx(r.o_orders ? 1 : "", `=IF(AC${n}=0,"",1)`));
  put({ v: r.o_units }, fx(r.o_orders ? r.o_units / r.o_orders : "", `=IF(AC${n}=0,"",AD${n}/AC${n})`));
  put({ v: r.o_customUnits }, fx(div(r.o_customUnits, r.o_nonSampleUnits), `=IF(${r.o_nonSampleUnits}=0,0,AE${n}/${r.o_nonSampleUnits})`));
  put({ v: r.o_sample }, fx(div(r.o_sample, r.o_orders), `=IF(AC${n}=0,0,AF${n}/AC${n})`));
  count(r.o_cancel);
  count(r.o_cancelShip);
  count(r.o_refund);
  put(
    fx(div(Y, base), `=IF(AC${n}-AF${n}=0,0,Y${n}/(AC${n}-AF${n}))`),
    fx(div(Y * an, base), `=IF(AC${n}-AF${n}=0,0,Y${n}*AN${n}/(AC${n}-AF${n}))`),
  );
  put({ v: n2(r.o_localRate, 4) }, E);
  // AL AM 人工列 · AN 汇率
  put(E, E);
  put(E, E);
  put({ v: an }, { v: ans });
  // AO 国内仓 + 海外仓各列
  let dom = 0;
  const units = layout.wh.map(() => 0);
  for (const [wh, u] of Object.entries(r.o_byWh)) {
    if (isFixedDomestic(wh) || whHit(wh, param?.domesticWh ?? [])) dom += u;
    if (!isFixedDomestic(wh)) layout.wh.forEach((h, i) => { if (whHeaderHit(h, wh)) units[i] += u; });
  }
  const whAll = dom + units.reduce((a, b) => a + b, 0);
  const whSum = `SUM($AO${n}:$${whLast}${n})`;
  put({ v: dom }, fx(div(dom, whAll), `=IF(${whSum}=0,0,AO${n}/${whSum})`));
  for (const u of units) {
    if (u > 0) put({ v: u }, fx(div(u, whAll), `=IF(${whSum}=0,0,INDIRECT(ADDRESS(ROW()-1,COLUMN()))/${whSum})`));
    else put(E, E);
  }
  // 3 组：财务单数 / 件数 / 成本
  put({ v: r.f_orders }, E);
  put({ v: r.f_units }, fx(r.f_orders ? n2(r.f_units / r.f_orders) : "", `=IF(${g(0)}${n}=0,"",ROUND(${g(1)}${n}/${g(0)}${n},2))`));
  for (const v of [r.f_product, r.f_pkg, r.f_op, r.f_total]) {
    const i = M.length;
    M.push({ v: n2(v) });
    S.push(ofGmvRmb(i));
  }
  put({ v: n2(r.f_avg) }, E);
  // G 财务毛利 · H 毛利率
  if (hasF) {
    const G = num(5) + div(num(11) + num(12) + num(13) + num(15), ans) + net;
    M[gi] = fx(G, `=F${n}+SUM(L${n}:N${n},P${n})/AN${s}+${netF}`);
    M[gi + 1] = fx(div(G, num(3)), `=IF(D${n}=0,0,G${n}/D${n})`);
  } else {
    M[gi] = DASH;
    M[gi + 1] = DASH;
  }
  return [M, S];
}

export const headersOf = (layout: Layout): string[] => [
  "月份", "国家", "店铺", "财务GMV", "财务后台退款", "财务回款", "财务毛利", "毛利率", "广告费", "ROI", "广告费(USD)", "产品成本+国内操作费", "头程成本", "海外仓一件代发",
  "海外仓储费用", "税筹", "平台费用", "进口关税", "自然流佣金", "广告佣金", "联盟机构佣金", "SFP服务费", "尾程费用", "平台赔偿", "销售GMV", "毛利值", "毛利率", "ROI / ACOS",
  "订单量", "销售件数", "刻字订单件数", "样品订单", "总取消/取消率", "发货后取消/率", "退货订单/退货率", "客单价", "本地发货/本地履约率", "直播GMV", "直播广告金", "汇率", "国内仓",
  ...layout.wh.map((h) => h.replace(/\s*\n\s*/g, " ")), "订单量", "件数", "产品成本", "包装费", "操作费", "总成本", "件均成本",
];
