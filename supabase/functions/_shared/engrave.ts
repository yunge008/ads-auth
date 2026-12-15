// 刻字订单客服跟进 —— 纯函数（Deno / Node 通用，无依赖）。
// 规则（负责人 2026-12-05 定）：
//   登记（第 4 版，12-15）：刻字 ≥1 件且客户留言为空（有留言不论件数都不登记）；下单（付款后进入 ON_HOLD / AWAITING_SHIPMENT）即登记。
//   关闭：商家备注 seller_note 非空（客户留言 buyer_message 不算，只展示）；客服在飞书「客服处理」选 已解决 / 已无刻字发货 / 已取消；已发货；已取消。
// 刻字判定：卖家 SKU 按「+」拆分，任一段以 -K / -2K 结尾（不分大小写）。
//   2026-12-05 用 PH/TH 11-28~12-03 共 15,182 单核对：与变体名 engraving / แกะสลัก 一致，例外只在变体名写法（如「ไม่มีแกะสลัก」「non-engraving」）。
//   例：AR807-2-2K+Bc8 → 刻字；AR333-B-K+AR3126-B-K → 刻字；AR303-A19 → 不刻字；AR333-B+B4 → 不刻字。

export type EngLine = { seller_sku?: string | null; display_status?: string | null; is_gift?: boolean | null };
export type EngOrder = {
  id: string;
  status?: string | null;
  create_time?: number | null;
  seller_note?: string | null;
  buyer_message?: string | null;
  line_items?: EngLine[] | null;
};

/** 待发货口径：这些状态 = 还没发货（AWAITING_COLLECTION 起算已发货，与财务口径「发货时间非空」一致） */
export const UNSHIPPED = new Set(["UNPAID", "ON_HOLD", "AWAITING_SHIPMENT", "PARTIALLY_SHIPPING"]);

export function isEngravedSku(sku: string | null | undefined): boolean {
  return (sku ?? "").split("+").some((c) => /-\d?K$/i.test(c.trim()));
}

/** 有效件数（202309 订单接口每件一行）：去掉已取消行与赠品 */
export function countLines(o: EngOrder): { items: number; engraved: number; skus: string } {
  const lines = (o.line_items ?? []).filter((li) => li.display_status !== "CANCELLED" && !li.is_gift);
  const eng = new Map<string, number>();
  for (const li of lines) {
    if (isEngravedSku(li.seller_sku)) {
      const k = li.seller_sku ?? "";
      eng.set(k, (eng.get(k) ?? 0) + 1);
    }
  }
  const skus = [...eng.entries()].map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join(", ");
  return { items: lines.length, engraved: [...eng.values()].reduce((a, b) => a + b, 0), skus };
}

/** 订单全部 SKU（有效行），按出现件数合并；刻字 SKU 排最前。例：[{sku:"AR807-1-2K", n:2, eng:true}, {sku:"AR141", n:1, eng:false}] */
export function orderSkus(o: EngOrder): { sku: string; n: number; eng: boolean }[] {
  const m = new Map<string, { sku: string; n: number; eng: boolean }>();
  for (const li of (o.line_items ?? []).filter((li) => li.display_status !== "CANCELLED" && !li.is_gift)) {
    const k = li.seller_sku ?? "";
    const e = m.get(k) ?? { sku: k, n: 0, eng: isEngravedSku(k) };
    e.n++;
    m.set(k, e);
  }
  return [...m.values()].sort((a, b) => Number(b.eng) - Number(a.eng));
}
export const skuText = (x: { sku: string; n: number }) => (x.n > 1 ? `${x.sku}×${x.n}` : x.sku);

/** 订单状态中文（与店铺数据导出 tts-order-export 的后台子状态一致） */
export const STATUS_CN: Record<string, string> = {
  UNPAID: "未付款", ON_HOLD: "待处理", AWAITING_SHIPMENT: "待发货", PARTIALLY_SHIPPING: "部分发货", AWAITING_COLLECTION: "待揽收",
  IN_TRANSIT: "运输中", DELIVERED: "已送达", COMPLETED: "已完成", CANCELLED: "已取消",
};

export type RuleOpts = { minItems?: number; minEngraved?: number; singleNoMsg?: boolean };
/** 登记规则第 4 版（负责人 2026-12-15，**变更**：取代第 3 版「刻字 ≥2 件有留言也登记」）：
 *  singleNoMsg=true（库默认）→ 刻字 ≥1 件且客户留言为空才登记，minEngraved 不再起作用。例：AR807-1-2K×2 + 留言「Front: Leo」→ 不登记。
 *  以下为第 3 版原注释（singleNoMsg=false 时 = 刻字 ≥ minEngraved）：
 *  刻字件数 ≥ minEngraved(2) → 登记；或 刻字 ≥1 件且客户留言为空（singleNoMsg）→ 登记。商家备注非空不登记（由 closeReason 处理）。
 *  minItems = 整单有效件数下限（默认 1 = 不限）。
 *  例：AR807-1-2K×2 → 登记；AR807-1-2K + AR141、客户留言空 → 登记；AR807-1-2K + AR141、客户留言「Lloyd」→ 不登记。 */
export function matchesRule(o: EngOrder, opts: RuleOpts | number = {}): boolean {
  const { minItems = 1, minEngraved = 2, singleNoMsg = true } = typeof opts === "number" ? { minItems: opts, minEngraved: 1, singleNoMsg: false } : opts;
  const c = countLines(o);
  if (c.items < minItems || c.engraved < 1) return false;
  // 第 4 版（负责人 2026-12-15，变更）：有客户留言一律不登记，刻字件数不限
  if (singleNoMsg) return !(o.buyer_message ?? "").trim();
  return c.engraved >= minEngraved;
}

/** 飞书「客服处理」下拉（负责人 2026-12-05）。前三项 = 客服已处理完 → 关闭；「沟通 N 次」只记录、继续跟进 */
export const SHEET_CLOSE = ["已解决", "已无刻字发货", "已取消"] as const;
export const SHEET_OPTIONS = [...SHEET_CLOSE, "沟通1次", "沟通2次", "沟通3次", "沟通4次", "沟通5次"];

export type CloseReason = "已备注" | "已发货" | "已取消" | (typeof SHEET_CLOSE)[number];

/** 已登记订单本轮的结论：null = 继续跟进。优先级：客服在飞书标的结果 > 已备注 > 已取消 > 已发货 */
export function closeReason(o: EngOrder | null, sheetValue = ""): CloseReason | null {
  const v = sheetValue.trim();
  if ((SHEET_CLOSE as readonly string[]).includes(v)) return v as CloseReason;
  if (!o) return null;
  if ((o.seller_note ?? "").trim()) return "已备注";
  if (o.status === "CANCELLED") return "已取消";
  if (o.status && !UNSHIPPED.has(o.status)) return "已发货";
  return null;
}

/** 北京时间 yyyy-mm-dd hh:mm */
export function bjTime(sec: number | null | undefined): string {
  if (!sec) return "";
  return new Date(sec * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
}

/** 下单至今（或至关闭）小时数，1 位小数 */
export function hoursSince(createSec: number | null | undefined, untilMs: number): number | null {
  if (!createSec) return null;
  return Math.round((untilMs / 1000 - createSec) / 360) / 10;
}

/** 「订单SKU」文本（`sku×n, sku`）→ 段列表，供整表重排时重建加粗标红（不依赖订单原文） */
export function parseSkuText(text: string): { sku: string; n: number; eng: boolean }[] {
  return String(text ?? "").split(", ").map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^(.*)×(\d+)$/);
    const sku = m ? m[1] : s;
    return { sku, n: m ? Number(m[2]) : 1, eng: isEngravedSku(sku) };
  });
}

/** 飞书表排序（负责人 2026-12-15）：订单状态「待发货」在前 → 刻字件数 倒序 → 总件数 倒序 → 首次登记 从早到晚。
 *  行 = A–O 值数组：D(3) 总件数、E(4) 刻字件数、G(6) 订单状态、L(11) 首次登记（"YYYY-MM-DD HH:mm"，字符串比较即时间序）。 */
export function compareSheetRows(a: unknown[], b: unknown[]): number {
  const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : 0);
  const p = (r: unknown[]) => (String(r[6] ?? "") === "待发货" ? 0 : 1);
  return p(a) - p(b) || num(b[4]) - num(a[4]) || num(b[3]) - num(a[3]) || String(a[11] ?? "").localeCompare(String(b[11] ?? ""));
}
