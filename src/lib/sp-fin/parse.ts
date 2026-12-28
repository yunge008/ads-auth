// 浏览器解析 Shopee 导出文件 → 标准行。只取计算用到的列：买家姓名、电话、地址、帐号、备注不进标准行、不上传、不写日志。
import * as XLSX from "xlsx";
import { F, FIN_FIELDS, type AdjLine, type Check, type IncomeLine, type OrderLine, type ParsedBatch, type SpSite, type SpSummary } from "./types";
import { variationEngraved } from "./skumap";

const MB = 1024 * 1024;
/** 解压后上限：正常 PH 单月 3 个分卷合计约 100MB */
const MAX_UNZIP = 600 * MB, MAX_FILE = 60 * MB;
const err = (m: string): never => { throw new Error(m); };

/** 读 zip 目录（不解压）：文件名、解压后大小；用来挡解压炸弹 */
export function zipEntries(buf: Uint8Array): { name: string; size: number }[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let e = buf.length - 22;
  while (e >= 0 && e > buf.length - 65_600 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0 || v.getUint32(e, true) !== 0x06054b50) err("不是有效的 zip / xlsx 文件");
  const n = v.getUint16(e + 10, true), out: { name: string; size: number }[] = [];
  let p = v.getUint32(e + 16, true);
  for (let i = 0; i < n; i++) {
    if (p + 46 > buf.length || v.getUint32(p, true) !== 0x02014b50) err("zip 目录损坏");
    const nl = v.getUint16(p + 28, true);
    out.push({ name: new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nl)), size: v.getUint32(p + 24, true) });
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}
function guard(buf: Uint8Array, name: string) {
  if (buf.length > MAX_FILE) err(`${name} 超过 ${MAX_FILE / MB}MB`);
  const total = zipEntries(buf).reduce((a, x) => a + x.size, 0);
  if (total > MAX_UNZIP) err(`${name} 解压后超过 ${MAX_UNZIP / MB}MB`);
}

type Grid = unknown[][];
const grid = (ws: XLSX.WorkSheet | undefined): Grid => (ws ? XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: true }) : []);
const str = (v: unknown) => { const s = v == null ? "" : String(v).trim(); return s === "-" || s === "nan" ? "" : s; };
const head = (r: unknown[] | undefined) => (r ?? []).map((x) => (x == null ? "" : String(x).trim()));
/** 金额：1,234.50 / (1,234.50) / - / 空 */
export function num(v: unknown): number {
  if (typeof v === "number") return v;
  const s = str(v).replace(/,/g, "");
  if (!s || s === "—") return 0;
  const neg = /^\(.*\)$/.test(s), n = Number(neg ? s.slice(1, -1) : s);
  if (!Number.isFinite(n)) err(`无法识别的数字「${s.slice(0, 20)}」`);
  return neg ? -n : n;
}
/** 日期 → YYYY-MM-DD；Excel 序列号也认 */
export function ymd(v: unknown): string {
  if (typeof v === "number") return new Date(Math.round((v - 25569) * 86400_000)).toISOString().slice(0, 10);
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(str(v));
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
}
const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const siteInName = (file: string): SpSite | "" => (/(?:^|[^A-Z])(PH|TH)(?:[^A-Z]|$)/.exec(file.toUpperCase())?.[1] as SpSite) ?? "";

// ── 结算文件 ──
const ACCOUNT: Record<string, SpSite> = { "artphro01.ph": "PH", "artphro.th": "TH" };
const CURRENCY: Record<string, SpSite> = { "₱": "PH", "฿": "TH" };
/** 有数但本来就不计入：重量、分期费率、只跟踪不计入的抵消项 */
const NOT_COUNTED = new Set(["编号", "订单编号", "退款ID", "买家帐号", "订单成立时间", "拨款完成日期", "买家付款方式", "买家付款方式详情_1", "分期付款计划 （如适用）", "installment rate", "优惠码", "物流承运商", "物流名称", "每个订单的实际总重量", "Hot Listing"]);
/** 这几项不在拨款金额里 */
const NOT_IN_PAYOUT = new Set<string>(["SFD:CB Infrastructure Fee", "SFD:CB Platform Shipping Fee", "SFD:CB Seller Growth Support Fee", "SFD:其他", "拨款金额", "损失赔偿", "退款给买家的现金金额", "退货/退款商品的按比例Shopee币抵消", "退货商品的按比例Shopee优惠券抵消"]);
const SUSPECT_DAYS = 180;

export function parseFinance(buf: Uint8Array, file: string): ParsedBatch {
  guard(buf, file);
  const wb = XLSX.read(buf, { type: "array", dense: true });
  if (!wb.Sheets.Income || !wb.Sheets.Summary) err("不是 Shopee 结算文件：缺 Income 或 Summary");
  const inc = grid(wb.Sheets.Income), hi = inc.findIndex((r) => str(r?.[0]) === "编号");
  if (hi < 0) err("Income 找不到表头行（编号）");
  const acct = str(inc[1]?.[0]), cur = /[₱฿]/.exec(str(inc[4]?.[0]))?.[0] ?? "", site = ACCOUNT[acct];
  if (!site) err(`不认识的卖家帐号「${acct}」`);
  if (CURRENCY[cur] !== site) err(`卖家帐号是 ${site}，小计币种是「${cur || "无"}」，对不上`);
  const named = siteInName(file);
  if (named && named !== site) err(`文件名写 ${named}，内容是 ${site}`);

  const H = head(inc[hi]), at = new Map<string, number>();
  H.forEach((h, i) => { if (h && !at.has(h)) at.set(h, i); });
  const pay = H.findIndex((h) => h.startsWith("拨款金额"));
  const missing = ["订单编号", "订单成立时间", "拨款完成日期", "商品原价", "商品折扣", "退款金額", "卖家支付运费", "佣金"].filter((h) => !at.has(h));
  if (pay < 0) missing.push("拨款金额");
  if (missing.length) err(`Income 缺列：${missing.join("、")}`);

  // 服务费拆分：缺这张表按 0
  const sf = grid(wb.Sheets["Service Fee Details"]), sh = head(sf[1]), split = new Map<string, number[]>();
  for (const r of sf.slice(2)) {
    if (!r || !str(r[0])) continue;
    const d = [0, 0, 0, 0];
    for (let i = 2; i < sh.length; i++) if (sh[i]) d[sh[i].includes("Infrastructure") ? 0 : sh[i].includes("Platform Shipping") ? 1 : sh[i].includes("Growth Support") ? 2 : 3] += num(r[i]);
    split.set(str(r[1]), d);
  }
  const SF = FIN_FIELDS.indexOf("SFD:CB Infrastructure Fee");
  const src = FIN_FIELDS.map((f, i) => (f === "拨款金额" ? pay : i >= SF && i < SF + 4 ? -1 : (at.get(f) ?? -1)));
  const extra = H.map((h, i) => ({ h, i })).filter(({ h, i }) => h && i !== pay && !NOT_COUNTED.has(h) && !src.includes(i)), extraSum = new Map<string, number>();
  const income: IncomeLine[] = [], paydates = new Set<string>(), sums = FIN_FIELDS.map(() => 0);
  for (const r of inc.slice(hi + 1)) {
    if (!r || !str(r[0])) continue;
    const id = str(r[at.get("订单编号")!]), d = ymd(r[at.get("订单成立时间")!]), s = split.get(id);
    if (!id || !d) err(`Income 第 ${str(r[0])} 行缺订单编号或订单成立时间`);
    const f = src.map((c, i) => (c >= 0 ? num(r[c]) : s && i >= SF && i < SF + 4 ? s[i - SF] : 0));
    f.forEach((v, i) => { sums[i] += v; });
    for (const { h, i } of extra) { const n = Number(String(r[i] ?? "").replace(/,/g, "")); if (r[i] != null && r[i] !== "" && n) extraSum.set(h, (extraSum.get(h) ?? 0) + (Number.isFinite(n) ? Math.abs(n) : 0)); }
    paydates.add(ymd(r[at.get("拨款完成日期")!]));
    income.push({ order_id: id, d, f });
  }
  if (!income.length) err("Income 没有订单行");
  const paydate = ymd(inc[1]?.[3]) || [...paydates][0];
  if (paydates.size !== 1 || !paydates.has(paydate)) err(`一份文件里有多个拨款日：${[...new Set([paydate, ...paydates])].join("、")}`);

  const S = new Map<string, number>();
  for (const r of grid(wb.Sheets.Summary)) { const k = str(r?.[0]) || str(r?.[1]), v = (r ?? []).slice(1).filter((x): x is number => typeof x === "number"); if (k && v.length) S.set(k, v[v.length - 1]); }
  const need = (k: string) => S.get(k) ?? (err(`Summary 缺「${k}」`) as never);
  const summary: SpSummary = { income: need("总收入"), expense: need("总花费"), adjust: need("总调整金额"), payout: need("总拨款金额") };

  const ag = grid(wb.Sheets.Adjustment), ai = ag.findIndex((r) => str(r?.[0]) === "编号"), ah = head(ag[ai]);
  const ac = (n: string) => ah.indexOf(n);
  if (ai >= 0 && (ac("调整场景") < 0 || ac("调整金额") < 0)) err("Adjustment 缺「调整场景」或「调整金额」列");
  const adjust: AdjLine[] = ai < 0 ? [] : ag.slice(ai + 1).filter((r) => r && str(r[0])).map((r) => {
    const g = (n: string) => (ac(n) < 0 ? "" : str(r[ac(n)]));
    return { dim: g("调整维度"), order_id: g("订单编号"), fee_type: g("费用类型"), scene: g("调整场景"), amount: num(r[ac("调整金额")]), note: g("备注").slice(0, 300) };
  });

  const payout = sums[FIN_FIELDS.indexOf("拨款金额")], adjSum = adjust.reduce((a, x) => a + x.amount, 0);
  const parts = sums.reduce((a, v, i) => (NOT_IN_PAYOUT.has(FIN_FIELDS[i]) ? a : a + v), 0);
  const ids = new Set(income.map((x) => x.order_id)), ds = income.map((x) => x.d).sort();
  const odd = [...extraSum].filter(([, v]) => v > 0.005).map(([k]) => k);
  const chk = (key: string, label: string, a: number, b: number): Check => ({ key, label, ok: near(a, b), detail: near(a, b) ? fmt(b) : `${fmt(a)} ≠ ${fmt(b)}，差 ${fmt(a - b)}`, block: true });
  const max = ds[ds.length - 1], lag = (Date.parse(paydate) - Date.parse(max)) / 86400_000;
  const nameDay = /(\d{2})(\d{2})(\d{2})/.exec(file.replace(/.*\s(?=\d{6})/, "")), notes: string[] = [];
  if (nameDay && `20${nameDay[1]}-${nameDay[2]}-${nameDay[3]}` !== paydate) notes.push(`文件名日期 ${nameDay[0]}，按文件内拨款日 ${paydate}`);
  if (ai < 0) notes.push("没有 Adjustment 表，调整按 0");
  if (!sf.length && site === "PH") notes.push("没有 Service Fee Details 表，服务费拆分按 0");
  if (lag > SUSPECT_DAYS) notes.push(`最晚一单创建于 ${max}，距拨款日 ${Math.round(lag)} 天`);
  return {
    site, kind: "fin", key: paydate, file, income, adjust,
    checks: [
      chk("sum", "收入 + 花费 + 调整 = 拨款", summary.income + summary.expense + summary.adjust, summary.payout),
      chk("income", "订单拨款合计 = 收入 + 花费", payout, summary.income + summary.expense),
      chk("adjust", "调整明细合计 = 总调整", adjSum, summary.adjust),
      chk("parts", "各明细列合计 = 订单拨款", parts, payout),
      { key: "dup", label: "同一订单没有重复行", ok: ids.size === income.length, detail: ids.size === income.length ? `${ids.size} 单` : `${income.length} 行只有 ${ids.size} 单，按行全部保留`, block: false },
      { key: "cols", label: "没有未对应的金额列", ok: !odd.length, detail: odd.length ? odd.join("、") : "", block: false },
    ],
    meta: { summary, order_min: ds[0], order_max: max, orders: ids.size, lines: income.length, payout, notes, suspect: lag > SUSPECT_DAYS },
  };
}

// ── 订单表 ──
type OrdCols = Record<"id" | "st" | "ct" | "sku" | "qty" | "ship" | "ff" | "rr" | "vn" | "paid" | "reason" | "sub" | "sv" | "svc" | "est" | "reb" | "rev" | "bpf", string> & Partial<Record<"comm" | "txn" | "method", string>>;
const COLS: Record<SpSite, OrdCols> = {
  PH: { id: "Order ID", st: "Order Status", ct: "Order Creation Date", sku: "SKU Reference No.", qty: "Quantity", ship: "Ship Time", ff: "Order fulfillment type", rr: "Return / Refund Status", vn: "Variation Name", paid: "Order Paid Time", reason: "Cancel reason",
    sub: "Product Subtotal", sv: "Seller Voucher(PHP)", svc: "Service Fee", est: "Estimated Shipping Fee", reb: "Shipping Rebate Estimate", rev: "Reverse Shipping Fee", bpf: "Buyer Paid Shipping Fee" },
  TH: { id: "หมายเลขคำสั่งซื้อ", st: "สถานะการสั่งซื้อ", ct: "วันที่ทำการสั่งซื้อ", sku: "เลขอ้างอิง SKU (SKU Reference No.)", qty: "จำนวน", ship: "เวลาส่งสินค้า", ff: "Order fulfillment type", rr: "สถานะการคืนเงินหรือคืนสินค้า", vn: "ชื่อตัวเลือก", paid: "เวลาการชำระสินค้า", reason: "เหตุผลในการยกเลิกคำสั่งซื้อ", method: "ช่องทางการชำระเงิน",
    sub: "ราคาขายสุทธิ", sv: "โค้ดส่วนลดชำระโดยผู้ขาย", comm: "ค่าคอมมิชชั่น", txn: "Transaction Fee", svc: "ค่าบริการ", est: "ค่าจัดส่งโดยประมาณ", reb: "ค่าจัดส่งที่ Shopee ออกให้โดยประมาณ", rev: "ค่าจัดส่งสินค้าคืน", bpf: "ค่าจัดส่งที่ชำระโดยผู้ซื้อ" },
};
const FF: Record<string, number> = { ps_csv_order_fulfillment_type_cb_seller: 1, Full: 2, "Fulfill by 3PF": 3 };
const COD = /เก็บเงินปลายทาง|cash on delivery/i, UNPAID_STATUS = /^unpaid$|ยังไม่ชำระ|ที่ต้องชำระ/i, NOT_RECEIVED = /payment not received|ไม่มีการชำระเงิน/i, CANCEL = /cancel|ยกเลิก/i;

/** 没付款 = 已取消或待付款 + 没有付款时间 + 不是货到付款 */
export function payCode(site: SpSite, o: { status: string; paid: string; reason: string; method: string }): number {
  if (o.paid || !(CANCEL.test(o.status) || UNPAID_STATUS.test(o.status))) return 0;
  if (site === "TH") return COD.test(o.method) ? 3 : 1;
  // PH 订单表没有付款方式列：只有系统因没收到付款取消（或状态就是待付款）能确定
  return NOT_RECEIVED.test(o.reason) || UNPAID_STATUS.test(o.status) ? 1 : 2;
}

type Part = { name: string; buf: Uint8Array };
const PART = /part_(\d+)_of_(\d+)/i;
function unzip(buf: Uint8Array, file: string): { list: Part[]; total: number } {
  if (!/\.zip$/i.test(file)) {
    const p = PART.exec(file);
    if (p && Number(p[2]) > 1) err(`只有第 ${p[1]} 卷，共 ${p[2]} 卷；上传完整的 zip`);
    return { list: [{ name: file, buf }], total: 1 };
  }
  const names = zipEntries(buf).map((x) => x.name).filter((n) => !n.endsWith("/") && !/__MACOSX|\.DS_Store/.test(n));
  if (!names.length) err("zip 是空的");
  if (names.length > 12) err(`zip 里有 ${names.length} 个文件，超过 12 个`);
  const bad = names.filter((n) => !/\.xlsx$/i.test(n));
  if (bad.length) err(`zip 里有不是 xlsx 的文件：${bad.slice(0, 3).join("、")}`);
  const cfb = XLSX.CFB.read(buf, { type: "buffer" });
  const list = names.map((n): Part => {
    const e = XLSX.CFB.find(cfb, `/${n}`) ?? XLSX.CFB.find(cfb, n);
    if (!e?.content) err(`zip 里的 ${n} 读不出来`);
    return { name: n, buf: new Uint8Array(e!.content as Uint8Array) };
  });
  const ps = list.map((x) => PART.exec(x.name)), total = Math.max(1, ...ps.map((p) => (p ? Number(p[2]) : 1)));
  if (total > 1 || list.length > 1) {
    const got = new Set(ps.map((p) => (p ? Number(p[1]) : 0)));
    const lack = Array.from({ length: total }, (_, i) => i + 1).filter((i) => !got.has(i));
    if (lack.length || list.length !== total) err(lack.length ? `缺第 ${lack.join("、")} 卷，共 ${total} 卷` : `应有 ${total} 卷，实际 ${list.length} 个文件`);
    list.sort((a, b) => Number(PART.exec(a.name)![1]) - Number(PART.exec(b.name)![1]));
  }
  return { list, total };
}

export function parseOrders(buf: Uint8Array, file: string): ParsedBatch {
  guard(buf, file);
  const { list, total } = unzip(buf, file), orders: OrderLine[] = [], first = new Map<string, OrderLine>(), seen = new Set<string>(), notes: string[] = [];
  let site: SpSite | "" = "", unpaid = 0, unknownFF = new Set<string>();
  const ranges: string[] = [];
  for (const p of list) {
    guard(p.buf, p.name);
    const wb = XLSX.read(p.buf, { type: "array", dense: true }), g = grid(wb.Sheets[wb.SheetNames[0]]), H = head(g[0]);
    const s: SpSite = H.includes(COLS.PH.id) && H.includes(COLS.PH.sub) ? "PH" : H.includes(COLS.TH.id) ? "TH" : err(`${p.name} 不是 Shopee PH / TH 订单表`);
    if (site && site !== s) err("同一个 zip 里混了两个站点");
    site = s;
    const C = COLS[s], lack = Object.values(C).filter((h) => !H.includes(h!));
    if (lack.length) err(`${p.name} 缺列：${lack.join("、")}`);
    const ix = Object.fromEntries(Object.entries(C).map(([k, h]) => [k, H.indexOf(h!)])) as Record<keyof OrdCols, number>;
    const range = /(20\d{6})_(20\d{6})/.exec(p.name);
    if (range) ranges.push(range[0]);
    for (const r of g.slice(1)) {
      const id = str(r?.[ix.id]);
      if (!id) continue;
      const t = (k: keyof OrdCols) => (ix[k] == null || ix[k] < 0 ? "" : str(r[ix[k]])), n = (k: keyof OrdCols) => (ix[k] == null || ix[k] < 0 ? 0 : num(r[ix[k]]));
      const d = ymd(r[ix.ct]), sku = t("sku").toUpperCase() || "NONE", ff = t("ff");
      if (!d) err(`订单 ${id} 没有创建时间`);
      if (ff && FF[ff] == null) unknownFF = unknownFF.add(ff);
      const pay = payCode(s, { status: t("st"), paid: t("paid"), reason: t("reason"), method: t("method") });
      const flags = (t("ship") ? F.SHIPPED : 0) | (CANCEL.test(t("st")) ? F.CANCEL : 0) | ((FF[ff] ?? 0) << 3) | (variationEngraved(t("vn")) ? F.ENG : 0) | (pay << 6) | (t("rr") ? F.RET : 0);
      const o: OrderLine = { order_id: id, d, sku, qty: n("qty"), flags, v: null, sub: null, act: null, est: null };
      orders.push(o);
      const sub = n("sub"), f = first.get(id);
      if (f) { f.sub! += sub; f.v! += sub; }
      else {
        o.sub = sub; o.v = sub - n("sv"); o.est = n("est");
        o.act = -n("comm") - n("txn") - n("svc") + n("bpf") + n("reb") - n("rev");
        first.set(id, o);
        if (pay === 1) unpaid++;
      }
      seen.add(d.slice(0, 7));
    }
  }
  if (!orders.length || !site) err("订单表没有数据行");
  const months = [...seen].sort(), key = months[0], named = siteInName(file), nm = /(20\d{2})(0[1-9]|1[0-2])(?!\d)/.exec(file);
  if (named && named !== site) err(`文件名写 ${named}，内容是 ${site}`);
  if (nm && `${nm[1]}-${nm[2]}` !== key && !months.includes(`${nm[1]}-${nm[2]}`)) err(`文件名写 ${nm[0]}，订单创建月是 ${months.join("、")}`);
  const ds = orders.map((o) => o.d).sort(), last = ds[ds.length - 1];
  const end = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5)), 0)).toISOString().slice(0, 10);
  if (last < end) notes.push(`订单到 ${last}，当月到 ${end}`);
  if (new Set(ranges).size > 1) notes.push(`各分卷日期范围不同：${[...new Set(ranges)].join("、")}`);
  for (const o of first.values()) { o.v = r2(o.v!); o.sub = r2(o.sub!); o.act = r2(o.act!); }
  return {
    site: site as SpSite, kind: "ord", key, file, orders,
    checks: [
      { key: "month", label: "订单都在同一创建月", ok: months.length === 1, detail: months.join("、"), block: true },
      { key: "parts", label: "分卷完整", ok: true, detail: `${total} 卷`, block: true },
      { key: "ff", label: "履约方式都认识", ok: !unknownFF.size, detail: [...unknownFF].join("、"), block: false },
    ],
    meta: { order_min: ds[0], order_max: last, orders: first.size, lines: orders.length, qty: orders.reduce((a, o) => a + o.qty, 0), v: r2([...first.values()].reduce((a, o) => a + o.v!, 0)), unpaid, parts: total, notes },
  };
}
const r2 = (n: number) => Math.round(n * 100) / 100;

/** 按内容判断是哪种文件 */
export function parseSpFile(buf: Uint8Array, file: string): ParsedBatch {
  if (/\.zip$/i.test(file)) return parseOrders(buf, file);
  guard(buf, file);
  const names = XLSX.read(buf, { type: "array", bookSheets: true }).SheetNames;
  return names.includes("Income") ? parseFinance(buf, file) : parseOrders(buf, file);
}

// ── 按日广告费 ──
export type AdLine = { site: SpSite; day: string; usd: number };
/** Excel 中文版另存的 CSV 是 GBK，其余按 UTF-8 */
function csvText(buf: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { return new TextDecoder("gb18030").decode(buf); }
}
/** 表头：日期 + PH / TH 列；或 日期 + 站点 + 广告费。金额单位 USD */
export function parseAdDays(buf: Uint8Array, file: string): AdLine[] {
  const csv = /\.csv$/i.test(file);
  if (!csv) guard(buf, file);
  const wb = csv ? XLSX.read(csvText(buf), { type: "string" }) : XLSX.read(buf, { type: "array" }), g = grid(wb.Sheets[wb.SheetNames[0]]);
  const hi = g.findIndex((r) => head(r).some((h) => /^(日期|date)$/i.test(h)));
  if (hi < 0) err("找不到「日期」列");
  const H = head(g[hi]), di = H.findIndex((h) => /^(日期|date)$/i.test(h)), si = H.findIndex((h) => /^(站点|国家|site)$/i.test(h)), ai = H.findIndex((h) => /广告费|花费|spend|cost/i.test(h));
  const wide = (["PH", "TH"] as SpSite[]).map((s) => ({ s, i: H.findIndex((h) => h.toUpperCase().replace(/\s/g, "").startsWith(s)) })).filter((x) => x.i >= 0);
  if (H.some((h) => /₱|฿|PHP|THB|本币/i.test(h))) err("广告费要填 USD，表头写的是本币");
  if (!(si >= 0 && ai >= 0) && !wide.length) err("要有 PH / TH 列，或「站点」+「广告费」列");
  const out = new Map<string, AdLine>();
  g.slice(hi + 1).forEach((r, k) => {
    const day = ymd(r?.[di]), row = hi + k + 2;
    const cells = si >= 0 && ai >= 0 ? [{ s: str(r?.[si]).toUpperCase() as SpSite, i: ai }] : wide;
    if (!day) { if ((r ?? []).some((x) => str(x)) && !/合计|total/i.test(str(r?.[di]))) err(`第 ${row} 行日期认不出来`); return; }
    for (const { s, i } of cells) {
      if (r[i] == null || str(r[i]) === "") continue;
      if (s !== "PH" && s !== "TH") err(`第 ${row} 行站点「${s}」不是 PH / TH`);
      const usd = num(r[i]);
      if (usd < 0) err(`第 ${row} 行广告费是负数`);
      if (out.has(`${s}|${day}`)) err(`${s} ${day} 出现两次`);
      out.set(`${s}|${day}`, { site: s, day, usd });
    }
  });
  if (!out.size) err("没有广告费数据");
  return [...out.values()];
}
