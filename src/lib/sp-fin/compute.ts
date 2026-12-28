// SP 月度汇总 91 列（A:CM）合并计算，列公式见 skill references/column-formulas.md；与 scripts/pymirror.py 对数
import { F, FIN_FIELDS, ffOf, payOf, type AdDay, type Cells, type FinBatch, type FinField, type OrdFact, type RateRange, type SpFeishu, type SpSite } from "./types";
import { skuUnit, type CostMap, type SkuUnit } from "./skumap";

/** 操作费 RMB/件；海外仓 RMB/件（Full + 3PF）；USD/CNY */
export const PARAMS = { opFee: 0.5, wh: { PH: 1.2, TH: 1.15 } as Record<SpSite, number>, usdCny: 0.147928994, bigAdj: 0.3 };
/** 没付款不计：1 = 确定没付款；基准模式（全部计入）只给核对脚本用 */
export type UnpaidRule = "certain" | "allNoPaidTime" | "keepAll";
const UNPAID: Record<UnpaidRule, number[]> = { certain: [1], allNoPaidTime: [1, 2], keepAll: [] };

const DAY = 86400_000;
const day = (s: string) => Date.parse(`${s}T00:00:00Z`) / DAY;
const iso = (d: number) => new Date(d * DAY).toISOString().slice(0, 10);
export const daysIn = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate();

export type FileRow = { b: FinBatch; rate: number | null; rateKind: "实际到账" | "估算" | "缺汇率"; usd: number | null; start: string; days: number; first: boolean };
/** 每份结算文件：汇率 + 结算周期（上一份进链文件拨款日 + 1 ～ 本次拨款日） */
export function fileRows(batches: FinBatch[], feishu: SpFeishu, rates: RateRange[]): FileRow[] {
  const prev = new Map<string, string>();
  return [...batches].sort((a, b) => a.site.localeCompare(b.site) || a.paydate.localeCompare(b.paydate)).map((b) => {
    const est = rates.find((r) => r.site === b.site && r.from <= b.paydate && (!r.to || b.paydate <= r.to));
    // 同店同日多笔到账先合并；日期对不上再按文件名找
    let hit = feishu.payback.filter((p) => p[0] === b.site && p[1] === b.paydate && p[2]);
    if (!hit.length) hit = feishu.payback.filter((p) => p[0] === b.site && p[2] && stem(p[3]) && stem(p[3]) === stem(b.file));
    const got = est ? 0 : hit.reduce((a, p) => a + (p[2] ?? 0), 0);
    const rate = est ? est.rate : got ? b.summary.payout / got : null;
    const p = prev.get(b.site), start = b.off_chain || !p ? b.paydate : iso(day(p) + 1);
    if (!b.off_chain) prev.set(b.site, b.paydate);
    return { b, rate, rateKind: est ? "估算" : rate ? "实际到账" : "缺汇率", usd: rate ? b.summary.payout / rate : null, start, days: day(b.paydate) - day(start) + 1, first: !p && !b.off_chain };
  });
}
const stem = (s: string) => s.replace(/\.xlsx$/i, "").replace(/\s+/g, "");
export const isBC = (scene: string) => scene === "Paid Ads Service";

/** 调整按结算周期自然日摊到月 */
export function spread(amount: number, start: string, end: string): Map<string, number> {
  const out = new Map<string, number>(), a = day(start), n = day(end) - a + 1;
  for (let i = 0; i < n; i++) { const m = iso(a + i).slice(0, 7); out.set(m, (out.get(m) ?? 0) + 1); }
  for (const [m, k] of out) out.set(m, (amount * k) / n);
  return out;
}

export type AdValue = { usd: number | null; kind: "日费用" | "飞书月费用" | "日费用不全" | "缺"; note: string };
/** 广告费：整月每天都有上传 → 日费用合计；否则飞书月费用；都没有才用不全的日费用 */
export function adOf(site: SpSite, ym: string, days: AdDay[], feishu: SpFeishu): AdValue {
  const d = days.find((x) => x.site === site && x.ym === ym), f = feishu.ads.find((x) => x[0] === ym), m = f?.[site === "PH" ? 1 : 2] ?? null;
  const both = d && m != null ? `日费用 ${d.days} 天合计 ${d.usd.toFixed(2)}，飞书 ${m.toFixed(2)}` : "";
  if (d && d.days >= daysIn(ym)) return { usd: d.usd, kind: "日费用", note: both };
  if (m != null) return { usd: m, kind: "飞书月费用", note: [both, f?.[3]].filter(Boolean).join("；") };
  if (d) return { usd: d.usd, kind: "日费用不全", note: `只有 ${d.days} / ${daysIn(ym)} 天` };
  return { usd: null, kind: "缺", note: "" };
}

export type Transit = Record<"C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M" | "N" | "O" | "P" | "Q" | "R" | "S" | "T" | "U", number>;
export type SpRow = {
  site: SpSite; ym: string; m: Cells; s: Cells; transit: Transit; ad: AdValue;
  /** 不计入的没付款订单：单数、件数、金额（本币） */ unpaid: { orders: number; units: number; v: number };
  /** PH：取消且没有付款时间、分不清是不是货到付款（已计入） */ unsure: { orders: number; v: number };
  settled: number; estRate: boolean; issues: string[];
};
export type BigAdj = { site: SpSite; ym: string; paydate: string; scene: string; amount: number; part: number; share: number; note: string };
export type MissSku = { sku: string; units: number; how: string; site: SpSite; ym: string };
export type SpPanel = { rows: SpRow[]; files: FileRow[]; big: BigAdj[]; missing: MissSku[]; /** 用到的 SKU 成本，锁定时一起存 */ usedCost: Map<string, Set<string>> };

const VOUCHER: FinField[] = ["Shopee回扣金额", "卖家赞助的优惠券", "卖家赞助的合资优惠券", "卖家赞助的 Shopee 币回扣", "卖家赞助的合资 Shopee 币回扣"];
const SHIP: [string, FinField][] = [["AB", "买家支付运费"], ["AD", "Shopee运费补贴"], ["AE", "卖家支付运费"], ["AF", "退货运费"], ["AG", "通过运费险计划节省下的运费总额"], ["AH", "退货给卖家的运费"], ["AI", "物流+：海外免退服务-派送失败场景服务费"], ["AJ", "物流+：海外免退服务-退货退款场景服务费"]];
const FEE: [string, FinField][] = [["AL", "联盟营销方案佣金"], ["AM", "佣金"], ["AN", "服务费"], ["AR", "平台基础设施费"], ["AS", "运费险计划活动服务费"], ["AT", "交易手续费"], ["AY", "技术支持费（营销支持）"], ["AZ", "广告自动充值"], ["BA", "FBS Fee"]];
const TAX: [string, FinField][] = [["AV", "关税"], ["AW", "Value-Added Tax (VAT)"], ["AX", "Import Duty"]];
/** 订单表没有、要按已结算费率估算的费用；PH 订单表没有佣金、交易费 */
const UNCOVERED: Record<SpSite, FinField[]> = {
  PH: ["联盟营销方案佣金", "佣金", "平台基础设施费", "运费险计划活动服务费", "交易手续费", "技术支持费（营销支持）", "FBS Fee"],
  TH: ["联盟营销方案佣金", "服务费", "平台基础设施费", "运费险计划活动服务费", "技术支持费（营销支持）", "FBS Fee"],
};
const UNCOVERED_ALL: FinField[] = ["通过运费险计划节省下的运费总额", "退货给卖家的运费", "物流+：海外免退服务-派送失败场景服务费", "物流+：海外免退服务-退货退款场景服务费", "Shopee回扣金额", "卖家赞助的合资优惠券", "卖家赞助的 Shopee 币回扣", "卖家赞助的合资 Shopee 币回扣"];
const IDX = new Map(FIN_FIELDS.map((f, i) => [f, i + 1]));
const div = (a: number, b: number | null) => (b ? a / b : null);

export type PanelInput = { batches: FinBatch[]; orders: OrdFact[]; feishu: SpFeishu; rates: RateRange[]; adDays: AdDay[]; cost: CostMap; /** 锁定时存下的成本，重算该月用它 */ frozen?: Map<string, CostMap>; unpaid?: UnpaidRule };

export function computeSp(input: PanelInput): SpPanel {
  const files = fileRows(input.batches, input.feishu, input.rates), skip = UNPAID[input.unpaid ?? "certain"];
  const add = <K,>(m: Map<K, number>, k: K, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  const fin = new Map<string, number[]>(), usd = new Map<string, number>(), bc = new Map<string, number>(), bd = new Map<string, number>();
  const est = new Set<string>(), noRate = new Set<string>(), parts: BigAdj[] = [];
  for (const { b, rate, rateKind, start } of files) {
    for (const [ym, v] of Object.entries(b.facts)) {
      const k = `${b.site}|${ym}`, a = fin.get(k) ?? Array(FIN_FIELDS.length + 1).fill(0);
      for (let i = 0; i < a.length; i++) a[i] += v[i] ?? 0;
      fin.set(k, a);
      if (rate) add(usd, k, (v[IDX.get("拨款金额")!] ?? 0) / rate);
      else noRate.add(k);
      if (rateKind === "估算") est.add(k);
    }
    for (const a of b.adjust) for (const [ym, p] of spread(a.amount, start, b.paydate)) {
      const k = `${b.site}|${ym}`;
      add(isBC(a.scene) ? bc : bd, k, p);
      if (!isBC(a.scene)) parts.push({ site: b.site, ym, paydate: b.paydate, scene: a.scene, amount: a.amount, part: p, share: 0, note: a.note });
    }
  }
  const missing: MissSku[] = [], usedCost = new Map<string, Set<string>>();
  const rmb = 1 / PARAMS.usdCny, memo = new Map<CostMap, Map<string, SkuUnit>>();
  const unitOf = (sku: string, cost: CostMap) => {
    let c = memo.get(cost);
    if (!c) memo.set(cost, (c = new Map()));
    let u = c.get(sku);
    if (!u) c.set(sku, (u = skuUnit(sku, cost)));
    return u;
  };

  const rows = [...input.orders].sort((a, b) => a.site.localeCompare(b.site) || a.ym.localeCompare(b.ym)).map((o): SpRow => {
    const { site, ym } = o, k = `${site}|${ym}`, f = fin.get(k) ?? Array(FIN_FIELDS.length + 1).fill(0);
    const gi = (n: FinField) => f[IDX.get(n)!] as number, sum = (ns: FinField[]) => ns.reduce((a, n) => a + gi(n), 0);
    const issues: string[] = [], cost = input.frozen?.get(k) ?? input.cost;
    if (!fin.has(k)) issues.push("还没有结算文件");
    if (noRate.has(k)) issues.push("有结算文件缺汇率");
    const CL = usd.get(k) ? gi("拨款金额") / usd.get(k)! : null;

    // ── 订单级 ──
    const t = { C: 0, D: 0, E: 0, F: 0, G: 0, H: 0, I: 0, N: 0, T: 0, U: 0, R: 0 }, unpaid = { orders: 0, units: 0, v: 0 }, unsure = { orders: 0, v: 0 };
    const c = { BG: 0, BK: 0, BL: 0, BM: 0, BO: 0, BP: 0, BQ: 0, BR: 0, BS: 0, BT: 0, BV: 0, BW: 0, BX: 0, BY: 0, CF: 0, CG: 0, CH: 0, CI: 0, CJ: 0, shipped: 0, CA: 0, CB: 0 };
    for (const [fl, n, v, sub, act, estShip] of o.doc.ord) {
      const st = fl & F.SETTLED, sh = fl & F.SHIPPED, cx = fl & F.CANCEL, ff = ffOf(fl), pay = payOf(fl);
      if (skip.includes(pay)) { unpaid.orders += n; unpaid.v += v; if (st) issues.push(`${n} 个没付款的订单有结算`); continue; }
      if (pay === 2) { unsure.orders += n; unsure.v += v; }
      c.BG += v; c.BK += n;
      if (st) { t.I += estShip; c.CF += n; if (ff === 1) t.N += sub; }
      if (!st && !cx) { t.C += n; t.D += v; t.E += sub; t.G += act; t.H += estShip; if (ff === 1) t.F += sub; }
      if (cx && !sh) t.T += v;
      if (cx && sh && !st) t.U += v;
      if (sh) { if (ff === 1) c.BO += n; if (ff === 2) c.BQ += n; if (ff === 3) c.BS += n; }
      if (cx) { c.BW += n; if (sh) c.BX += n; }
      if (fl & F.RET) c.BY += n;
    }
    // ── SKU 行 ──
    const wh = PARAMS.wh[site], used = new Set<string>(), miss = new Map<string, MissSku>();
    for (const [sku, fl, q] of o.doc.sku) {
      const st = fl & F.SETTLED, sh = fl & F.SHIPPED, cx = fl & F.CANCEL, ff = ffOf(fl);
      if (skip.includes(payOf(fl))) { unpaid.units += q; continue; }
      const u = unitOf(sku, cost);
      u.keys.forEach((x) => used.add(x));
      c.BL += q;
      if (!cx) c.BM += q;
      if (sh) {
        c.shipped += q;
        if (ff === 1) c.BP += q; if (ff === 2) c.BR += q; if (ff === 3) c.BT += q;
        if (u.eng || fl & F.ENG) c.BV += q;
      }
      if (st && sh) {
        c.CA += q * u.prod; c.CB += q * u.pkg; c.CG += q;
        if (ff === 2) c.CH += q; if (ff === 3) c.CI += q;
        if (u.missing) c.CJ += q;
      } else if (!st && (!cx || sh)) t.R += q * (u.prod + u.pkg + PARAMS.opFee) + (ff >= 2 ? q * wh : 0);
      if (u.missing && (sh || !cx)) { const x = miss.get(u.sku); if (x) x.units += q; else miss.set(u.sku, { sku: u.sku, units: q, how: u.how, site, ym }); }
    }
    usedCost.set(k, used);
    missing.push(...miss.values());

    // ── 财务 ──
    const RS = gi("商品原价") + gi("商品折扣"), x = (n: number) => (CL ? n / CL : 0);
    const BC = bc.get(k) ?? 0, BD = bd.get(k) ?? 0, BE = gi("损失赔偿"), AU = sum(TAX.map((y) => y[1]));
    const U = x(sum(VOUCHER)), AA = x(sum(SHIP.map((y) => y[1]))), AK = x(sum(FEE.map((y) => y[1])) + AU);
    const J = x(RS), Q = x(RS + gi("退款金額")), P = Q + U + AA + AK, BB = x(BC + BD);
    const CC = c.CG * PARAMS.opFee, CD = wh * (c.CH + c.CI), BZ = (c.CA + c.CB + CC + CD) / rmb;
    const ad = adOf(site, ym, input.adDays, input.feishu), M = ad.usd ?? 0;
    if (ad.kind === "缺" || ad.kind === "日费用不全") issues.push(ad.kind === "缺" ? "缺广告费" : `广告费${ad.note}`);
    const K = P + BB, E = K + x(BE) - BZ, N = -x(gi("广告自动充值") + BC), G = E - M + N;
    // ── 在途估算 ──
    const ratio = t.I ? -gi("卖家支付运费") / t.I : 1, L = sum([...UNCOVERED[site], ...UNCOVERED_ALL]), mr = RS ? L / RS : 0, tr = t.N ? AU / t.N : 0;
    const tp = t.G - t.H * ratio + mr * t.E + tr * t.F, tq = x(tp), ts = t.R / rmb;
    const transit: Transit = { ...t, J: ratio, K: RS, L, M: mr, O: tr, P: tp, Q: tq, S: ts };
    const BF = x(c.BG), BH = BF - M + U - x(gi("卖家赞助的优惠券")) + AA + AK - x(gi("广告自动充值")) + x(BD) + x(BE) - BZ + tq - ts;
    const BGs = c.BG - t.T, BFs = x(BGs), BHs = BH - x(t.T) + x(gi("退款金額")) - x(t.U);

    const m: Cells = {
      C: J, D: E - J, E, F: J ? E / J : 0, G, H: J ? G / J : 0, I: M ? J / Math.abs(M) : null, J, K, L: div(J, f[0]), M, N, O: f[0], P, Q,
      R: gi("商品原价"), S: gi("商品折扣"), T: gi("退款金額"), U, V: gi("Shopee回扣金额"), W: gi("卖家赞助的优惠券"), X: gi("卖家赞助的合资优惠券"), Y: gi("卖家赞助的 Shopee 币回扣"), Z: gi("卖家赞助的合资 Shopee 币回扣"),
      AA, AC: 0, AK, AO: gi("SFD:CB Infrastructure Fee"), AP: gi("SFD:CB Platform Shipping Fee"), AQ: gi("SFD:CB Seller Growth Support Fee"), AU,
      BB, BC, BD, BE, BF, BG: c.BG, BH, BI: BF ? BH / BF : 0, BJ: M ? BF / Math.abs(M) : null, BK: c.BK, BL: c.BL, BM: c.BM, BN: c.BK ? c.BL / c.BK : 0,
      BO: c.BO, BP: c.BP, BQ: c.BQ, BR: c.BR, BS: c.BS, BT: c.BT, BU: c.shipped ? (c.BR + c.BT) / c.shipped : 0, BV: c.BV, BW: c.BW, BX: c.BX, BY: c.BY,
      BZ, CA: c.CA, CB: c.CB, CC, CD, CE: c.CG ? (c.CA + c.CB + CC + CD) / c.CG : 0, CF: c.CF, CG: c.CG, CH: c.CH, CI: c.CI, CJ: c.CJ,
      CK: c.shipped ? (c.CG - c.CJ) / c.shipped : 0, CL, CM: rmb,
    };
    for (const [col, n] of [...SHIP, ...FEE, ...TAX]) m[col] = gi(n);
    const row: SpRow = { site, ym, m, s: subRow(m), transit, ad, unpaid, unsure, settled: f[0], estRate: est.has(k), issues };
    Object.assign(row.s, { BF: BFs, BG: BGs, BH: BHs, BI: BFs ? BHs / BFs : 0 });
    return row;
  });
  const big = parts.flatMap((p) => { const s = Math.abs(p.part) / Math.abs(bd.get(`${p.site}|${p.ym}`) || 1); return s > PARAMS.bigAdj && rows.some((r) => r.site === p.site && r.ym === p.ym) ? [{ ...p, share: s }] : []; });
  return { rows, files, big, missing: missing.sort((a, b) => b.units - a.units), usedCost };
}

const list = (s: string) => s.split(" ");
const BY_GMV = list("D E G J K M N P Q U AA AK BB BZ"), BY_LOCAL = list("R S T V W X Y Z AB AC AD AE AF AG AH AI AJ AL AM AN AO AP AQ AR AS AT AU AV AW AX AY AZ BA BC BD BE");
const BY_UNITS = list("BM BV"), BY_LIVE = list("BP BR BT CG CH CI"), BY_ORDERS = list("BO BQ BS BW BX BY CF"), BY_RMB = list("CA CB CC CD");
/** 副行占比，分母同飞书「月度汇总」现有公式；BF:BI 副行是去掉发货前取消的金额，另算 */
export function subRow(m: Cells): Cells {
  const s: Cells = {}, put = (cols: string[], d: number) => cols.forEach((c) => { s[c] = m[c] == null ? null : div(m[c]!, d); });
  put(BY_GMV, m.C ?? 0); put(BY_LOCAL, (m.R ?? 0) + (m.S ?? 0)); put(BY_UNITS, m.BL ?? 0); put(BY_LIVE, m.BM ?? 0); put(["CJ"], m.CG ?? 0); put(BY_ORDERS, m.BK ?? 0); put(BY_RMB, (m.C ?? 0) * (m.CM ?? 0));
  return s;
}
