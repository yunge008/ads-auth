// TikTok Shop 店铺固定内容导出（只读）。前端分片续跑：首次不带 cursor，返回 {columns, rows, next_cursor}；
// next_cursor 非空就原样带回继续调，直到为 null，前端再拼成和卖家后台导出一致列名的 xlsx。
//
// kind：
//   orders     月度订单（按下单时间、店铺本地时区），列名/顺序 = 后台「订单导出」CSV，一行一个 SKU
//   finance    月度财务结算（按结算单生成时间、店铺本地时区），列名 = 后台「订单详情」页签，一行一笔交易（订单维度）
//              另返回 statements（= 后台「对账单」页签）
//   products   最新商品信息（在售），列名 = 后台「批量编辑-全部信息」模板固定列（不含起拍价、商品属性），最右加「活动价」（来自 activity_id 指定的活动）
//   affiliate  月度联盟订单（按下单时间），SKU 级；前端按 group 字段拆成「达人」「服务商」两张表
//   samples    待审申样 + 审核建议（推荐批准 / 待审核 / 不批准），只读，不调审样接口
//   samples_cache_get / _step  申样审核（1218.679；1218.685 申样单落库 sample_applications）：读 / 定时预拉一步（允许 cron）
//   samples_track_list  寄样跟踪列表（1218.687）
//   samples_creator_gmv  申样审核「出单 7/30 天」：按用户名汇总达人出单 GMV（1218.680）
//   sync       每日增量入库（part=orders|finance）：订单按 update_time、结算单按 statement_time 增量拉，原文写入
//              tts_orders / tts_finance_statements / tts_finance_tx，进度写 tts_sync_state。允许 cron（x-cron-key）调用。
//              接口里出现口径表未登记、且金额非 0 的字段 → 记入 tts_sync_state.unknown_fields 并返回 new_unknown（由路由发飞书）。
//
// 所有 TTS 调用都经 _shared/tts.ts 的只读闸门；本函数只用 GET 和 /search 类 POST。
// 订单导出另用 Search Returns 补退货件数/退款金额/Return/Refund 标记，用 Get Warehouse List 补仓库名称。
// 鉴权：1221.712 起按页面权限（达人建联 / 店铺数据导出），sync 等仍仅管理员。
import { admin, requireAdmin, verifyPasscode } from "../_shared/auth.ts";
import { cronAuthed } from "../_shared/cron.ts";
import { corsHeaders } from "../_shared/feishu.ts";
import { readPaged } from "../_shared/paged.ts";
import { ttsCall, type TtsResult } from "../_shared/tts.ts";

type Shop = { shop_id: string; shop_cipher: string; shop_name: string | null; region: string | null; access_token: string; app_code?: string | null };
type Cell = string | number | null;
type Chunk = {
  kind: string;
  columns: string[];
  rows: Cell[][];
  next_cursor: Record<string, unknown> | null;
  progress: { done: number; total: number | null; unit: string };
  meta?: Record<string, unknown>;
  errors: string[];
};

// Supabase Edge Function 单次请求上限约 150s；软线后不再开新页，留足返回时间。
const SOFT_MS = 45_000;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
function bad(msg: string): never {
  const e = new Error(msg) as Error & { status: number };
  e.status = 400;
  throw e;
}
function apiErr(name: string, r: TtsResult): string {
  return `${name} 失败：http=${r.http_status} code=${r.code} ${r.message} request_id=${r.request_id}`;
}

async function loadShop(shopId: unknown): Promise<Shop> {
  const id = String(shopId ?? "").trim();
  if (!id) bad("shop_id 必填");
  const { data, error } = await admin().from("tts_shops").select("shop_id,shop_cipher,shop_name,region,access_token,app_code").eq("shop_id", id).maybeSingle();
  if (error) throw error;
  if (!data) bad(`tts_shops 里没有 shop_id=${id}`);
  return data as Shop;
}

// ── 时间 ────────────────────────────────────────────────────────────────────
const REGION_UTC_OFFSET: Record<string, number> = { PH: 8, MY: 8, SG: 8, TH: 7, VN: 7, ID: 7, JP: 9, GB: 0, US: -8, MX: -6, BR: -3 };
function offsetOf(shop: Shop): number {
  const off = REGION_UTC_OFFSET[(shop.region ?? "").toUpperCase()];
  if (off === undefined) bad(`未配置 ${shop.region} 的时区`);
  return off;
}
/** month=YYYY-MM（店铺本地时区）→ [from, to) 秒级时间戳 */
function monthWindow(shop: Shop, month: unknown) {
  const m = String(month ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) bad("month 格式应为 YYYY-MM");
  const [y, mo] = m.split("-").map(Number);
  const off = offsetOf(shop);
  const from = Date.UTC(y, mo - 1, 1) / 1000 - off * 3600;
  const to = Date.UTC(y, mo, 1) / 1000 - off * 3600;
  return { from, to, off };
}
const p2 = (n: number) => String(n).padStart(2, "0");
/** 和后台导出一致的时间文本：PH / US 为 MM/DD/YYYY h:mm:ss AM/PM，TH 等为 DD/MM/YYYY HH:mm:ss（店铺本地时区；US 2026-12-03 与后台 11 月表 54/54 行核对） */
function fmtTime(ts: unknown, shop: Shop): string {
  const n = Number(ts ?? 0);
  if (!n) return "";
  const d = new Date((n + offsetOf(shop) * 3600) * 1000);
  const Y = d.getUTCFullYear(), M = p2(d.getUTCMonth() + 1), D = p2(d.getUTCDate());
  const h = d.getUTCHours(), mi = p2(d.getUTCMinutes()), s = p2(d.getUTCSeconds());
  if (["PH", "US"].includes((shop.region ?? "").toUpperCase())) {
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${M}/${D}/${Y} ${h12}:${mi}:${s} ${h < 12 ? "AM" : "PM"}`;
  }
  return `${D}/${M}/${Y} ${p2(h)}:${mi}:${s}`;
}
/** 结算单日期：后台显示 = statement_time（UTC，均为 0 点）的日期 + 1 天。
 *  2026-11-25 TH 8–9 月 60/60 张结算单与后台财务表核对一致；原按店铺本地时区显示，每月 1 号的结算单会被记成上月最后一天（原有问题，已修）。 */
function fmtStatementDate(ts: unknown): string {
  const n = Number(ts ?? 0);
  if (!n) return "";
  const d = new Date((n + 86400) * 1000);
  return `${d.getUTCFullYear()}/${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}`;
}
/** 财务按结算月取数的窗口：结算日期在 month 内 ⇔ statement_time ∈ [当月 1 日 − 1 天, 下月 1 日 − 1 天)（UTC） */
function statementMonthWindow(month: unknown) {
  const m = String(month ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) bad("month 格式应为 YYYY-MM");
  const [y, mo] = m.split("-").map(Number);
  return { from: Date.UTC(y, mo - 1, 1) / 1000 - 86400, to: Date.UTC(y, mo, 1) / 1000 - 86400 };
}
/** YYYY-MM 往后 n 个月 */
function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
function fmtDate(ts: unknown, shop: Shop): string {
  const n = Number(ts ?? 0);
  if (!n) return "";
  const d = new Date((n + offsetOf(shop) * 3600) * 1000);
  return `${d.getUTCFullYear()}/${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}`;
}

// ── 金额（按分计算，避免浮点误差）────────────────────────────────────────────
const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100) || 0;
const money = (c: number) => Number((c / 100).toFixed(2));
const num = (v: unknown): Cell => (v === undefined || v === null || v === "" ? null : Number(v));
const amt = (o: unknown): Cell => num((o as { amount?: string } | undefined)?.amount);
const pct = (rate: unknown): string => (rate === undefined || rate === null || rate === "" ? "" : `${Number(rate) / 100}%`);

// ═══ 1. 订单 ═══════════════════════════════════════════════════════════════
export const ORDER_COLUMNS = [
  "Order ID", "Order Status", "Order Substatus", "Cancelation/Return Type", "Normal or Pre-order", "SKU ID", "Seller SKU", "Product Name",
  "Variation", "Quantity", "Sku Quantity of return", "SKU Unit Original Price", "SKU Subtotal Before Discount", "SKU Platform Discount",
  "SKU Seller Discount", "SKU Subtotal After Discount", "Shipping Fee After Discount", "Original Shipping Fee", "Shipping Fee Seller Discount",
  "Shipping Fee Platform Discount", "Payment platform discount", "Taxes", "Order Amount", "Order Refund Amount", "Created Time", "Paid Time",
  "RTS Time", "Shipped Time", "Delivered Time", "Cancelled Time", "Cancel By", "Cancel Reason", "Fulfillment Type", "Warehouse Name",
  "Tracking ID", "Delivery Option", "Shipping Provider Name", "Buyer Message", "Buyer Username", "Recipient", "Phone #", "Country", "Region",
  "Province", "Municipality", "Barangay", "Detail Address", "Additional address information", "Payment Method", "Weight(kg)",
  "Product Category", "Package ID", "Seller Note", "Checked Status", "Checked Marked by", "Order Channel", "Creator Handle",
];
// TH 后台导出的地址列和 PH 不同（Zipcode/District，没有 Region/Municipality/Barangay）
const ORDER_COLUMNS_TH = ORDER_COLUMNS.flatMap((c) =>
  c === "Phone #" ? ["Phone #", "Zipcode"]
  : c === "Region" || c === "Municipality" || c === "Barangay" ? []
  : c === "Province" ? ["Province", "District"]
  : [c]
);
// 已在 10 月数据中见过的：COMPLETED/CANCELLED/IN_TRANSIT/DELIVERED；其余为按含义翻译，未核验
const ORDER_STATUS: Record<string, [string, string]> = {
  UNPAID: ["未付款", "未付款"], ON_HOLD: ["待发货", "待处理"], AWAITING_SHIPMENT: ["待发货", "待发货"],
  PARTIALLY_SHIPPING: ["待发货", "部分发货"], AWAITING_COLLECTION: ["待发货", "待揽收"], IN_TRANSIT: ["已发货", "运输中"],
  DELIVERED: ["已发货", "已送达"], COMPLETED: ["已完成", "已完成"], CANCELLED: ["已取消", "已取消"],
};
const CANCEL_BY: Record<string, string> = { BUYER: "User", SELLER: "Seller", SYSTEM: "System", OPERATOR: "Operator" };
const FULFILL: Record<string, string> = { FULFILLMENT_BY_SELLER: "Fulfillment by seller", FULFILLMENT_BY_TIKTOK: "Fulfillment by TikTok" };

type LineItem = {
  sku_id?: string; seller_sku?: string; product_name?: string; sku_name?: string; sku_type?: string;
  original_price?: string; sale_price?: string; seller_discount?: string; platform_discount?: string;
};
type Order = {
  id: string; status?: string; create_time?: number; paid_time?: number; rts_time?: number; collection_time?: number; delivery_time?: number;
  cancel_time?: number; cancellation_initiator?: string; cancel_reason?: string; fulfillment_type?: string; tracking_number?: string;
  delivery_option_name?: string; shipping_provider?: string; buyer_message?: string; payment_method_name?: string; seller_note?: string;
  packages?: Array<{ id?: string }>; line_items?: LineItem[]; payment?: Record<string, string>; warehouse_id?: string;
  recipient_address?: { postal_code?: string; district_info?: Array<{ address_level?: string; address_name?: string }> };
};

/** 退货退款（Search Returns）按订单汇总：每个 SKU 的退货件数、退款金额（分） */
type ReturnInfo = Map<string, { qty: number; refund: number }>;
type Enrich = { warehouses: Map<string, string>; returns: Map<string, ReturnInfo> };

async function warehouseNames(shop: Shop, errors: string[]): Promise<Map<string, string>> {
  const r = await ttsCall<{ warehouses?: Array<{ id?: string; name?: string }> }>({
    method: "GET", path: "/logistics/202309/warehouses", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
  });
  if (r.code !== 0) { errors.push(apiErr("warehouses", r)); return new Map(); }
  return new Map((r.data?.warehouses ?? []).map((w) => [w.id ?? "", w.name ?? ""]));
}

type ReturnOrder = {
  order_id?: string; return_status?: string; return_type?: string;
  return_line_items?: Array<{ sku_id?: string; refund_amount?: { refund_total?: string } }>;
};
/** 按订单号查退货退款单；全部申请都计入（含被拒绝、买家取消），与后台「Cancelation/Return Type」及入库转换层 returnsInfo 默认口径一致（2026-11-25 TH 8–9 月逐单验证，见 docs/AUTO_DATA_PLAN.md） */
async function returnsFor(shop: Shop, orderIds: string[], errors: string[]): Promise<Map<string, ReturnInfo>> {
  const out = new Map<string, ReturnInfo>();
  if (!orderIds.length) return out;
  let tok = "";
  do {
    const r = await ttsCall<{ return_orders?: ReturnOrder[]; next_page_token?: string }>({
      method: "POST", path: "/return_refund/202602/returns/search", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 50, page_token: tok }, body: { order_ids: orderIds },
    });
    if (r.code !== 0) { errors.push(apiErr("returns/search", r)); break; }
    for (const ro of r.data?.return_orders ?? []) {
      if (!ro.order_id) continue;
      const m = out.get(ro.order_id) ?? new Map();
      for (const li of ro.return_line_items ?? []) {
        const k = li.sku_id ?? "";
        const a = m.get(k) ?? { qty: 0, refund: 0 };
        a.qty++; a.refund += cents(li.refund_amount?.refund_total);
        m.set(k, a);
      }
      out.set(ro.order_id, m);
    }
    tok = r.data?.next_page_token ?? "";
  } while (tok);
  return out;
}


/** 入库用：按订单号取**全部**退货退款申请（不按状态过滤），逐 SKU 行保留状态，口径在转换层判断。
 *  （后台订单导出「Cancelation/Return Type」与只取未拒绝/未取消申请的口径对不上，2026-11-25 TH 8–9 月对账发现，见 docs/AUTO_DATA_PLAN.md） */
type ReturnLine = { return_id: string; return_status: string; return_type: string; sku_id: string; refund_total: number };
async function returnsAllFor(shop: Shop, orderIds: string[], errors: string[]): Promise<Map<string, ReturnLine[]>> {
  const out = new Map<string, ReturnLine[]>();
  if (!orderIds.length) return out;
  let tok = "";
  do {
    const r = await ttsCall<{ return_orders?: Array<ReturnOrder & { return_id?: string }>; next_page_token?: string }>({
      method: "POST", path: "/return_refund/202602/returns/search", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 50, page_token: tok }, body: { order_ids: orderIds },
    });
    if (r.code !== 0) { errors.push(apiErr("returns/search", r)); break; }
    for (const ro of r.data?.return_orders ?? []) {
      if (!ro.order_id) continue;
      const list = out.get(ro.order_id) ?? [];
      for (const li of ro.return_line_items ?? []) {
        list.push({ return_id: ro.return_id ?? "", return_status: ro.return_status ?? "", return_type: ro.return_type ?? "", sku_id: li.sku_id ?? "", refund_total: money(cents(li.refund_amount?.refund_total)) });
      }
      out.set(ro.order_id, list);
    }
    tok = r.data?.next_page_token ?? "";
  } while (tok);
  return out;
}

/** 后台（中文界面）导出的配送方式名称；2026-12-03 PH/PH2/MY/VN/SG/US 11 月逐行核对（PH 的 Next-day delivery 后台也写「标准运输」） */
const DELIVERY_OPTION: Record<string, string> = {
  "Standard shipping": "标准运输", "Next-day delivery": "标准运输", "Global standard shipping": "全球标准运输服务",
  "Global economy shipping": "全球经济运输服务", "Self-collection": "自取",
};
function orderRows(o: Order, shop: Shop, th: boolean, en?: Enrich): Cell[][] {
  const p = o.payment ?? {};
  const [st, sub] = ORDER_STATUS[o.status ?? ""] ?? [o.status ?? "", o.status ?? ""];
  const lv = new Map((o.recipient_address?.district_info ?? []).map((d) => [d.address_level ?? "", d.address_name ?? ""]));
  // 一个 line_item = 一件；按 SKU 汇总（与后台一行一个 SKU 一致）
  const skus = new Map<string, { li: LineItem; qty: number; orig: number; sale: number; sd: number; pd: number }>();
  for (const li of o.line_items ?? []) {
    const k = li.sku_id ?? "";
    const a = skus.get(k) ?? { li, qty: 0, orig: 0, sale: 0, sd: 0, pd: 0 };
    a.qty++; a.orig += cents(li.original_price); a.sale += cents(li.sale_price); a.sd += cents(li.seller_discount); a.pd += cents(li.platform_discount);
    skus.set(k, a);
  }
  // API 的 SKU 平台折扣含「支付平台优惠」，后台导出把它单列在 Payment platform discount。
  // 按 SKU 折后金额比例分摊、尾差给最后一个 SKU（PH 10-08 多 SKU 订单 5/5 与后台一致）。
  const list = [...skus.values()];
  const pay = cents(p.payment_platform_discount);
  const saleSum = list.reduce((s, a) => s + a.sale, 0);
  let left = pay;
  list.forEach((a, i) => {
    const share = i === list.length - 1 ? left : (saleSum ? Math.round(pay * a.sale / saleSum) : 0);
    left -= share;
    a.pd -= share;
  });
  const ret = en?.returns.get(o.id);
  const cancelled = o.status === "CANCELLED";
  const cancelType = cancelled ? "Cancel" : ret ? "Return/Refund" : "";
  // 后台导出：已取消订单的「退货件数 = 购买件数、退款金额 = SKU 折后小计」（不论是否付款；2026-12-03 PH/PH2/MY/VN/SG/US 11 月全部取消行一致）
  return list.map((a) => {
    const r: Record<string, Cell> = {
      "Order ID": o.id, "Order Status": st, "Order Substatus": sub, "Cancelation/Return Type": cancelType,
      "Normal or Pre-order": a.li.sku_type === "PRE_ORDER" ? "Pre-order" : "Normal",
      "SKU ID": a.li.sku_id ?? "", "Seller SKU": a.li.seller_sku ?? "", "Product Name": a.li.product_name ?? "", "Variation": a.li.sku_name ?? "",
      "Quantity": a.qty, "Sku Quantity of return": cancelled ? a.qty : en ? (ret?.get(a.li.sku_id ?? "")?.qty ?? 0) : null, "SKU Unit Original Price": money(Math.round(a.orig / a.qty)),
      "SKU Subtotal Before Discount": money(a.orig), "SKU Platform Discount": money(a.pd), "SKU Seller Discount": money(a.sd),
      "SKU Subtotal After Discount": money(a.sale),
      "Shipping Fee After Discount": num(p.shipping_fee), "Original Shipping Fee": num(p.original_shipping_fee),
      "Shipping Fee Seller Discount": num(p.shipping_fee_seller_discount), "Shipping Fee Platform Discount": num(p.shipping_fee_platform_discount),
      "Payment platform discount": money(pay), "Taxes": num(p.tax), "Order Amount": num(p.total_amount), "Order Refund Amount": cancelled ? money(a.sale) : en ? money(ret?.get(a.li.sku_id ?? "")?.refund ?? 0) : null,
      "Created Time": fmtTime(o.create_time, shop), "Paid Time": fmtTime(o.paid_time, shop), "RTS Time": fmtTime(o.rts_time, shop),
      "Shipped Time": fmtTime(o.collection_time, shop), "Delivered Time": fmtTime(o.delivery_time, shop), "Cancelled Time": fmtTime(o.cancel_time, shop),
      "Cancel By": CANCEL_BY[o.cancellation_initiator ?? ""] ?? (o.cancellation_initiator ?? ""), "Cancel Reason": o.cancel_reason ?? "",
      "Fulfillment Type": FULFILL[o.fulfillment_type ?? ""] ?? (o.fulfillment_type ?? ""), "Warehouse Name": en?.warehouses.get(o.warehouse_id ?? "") ?? "",
      "Tracking ID": o.tracking_number ?? "", "Delivery Option": DELIVERY_OPTION[o.delivery_option_name ?? ""] ?? (o.delivery_option_name ?? ""),
      // 后台：没有运单号的订单（未发货就取消）承运商留空
      "Shipping Provider Name": o.tracking_number ? (o.shipping_provider ?? "") : "",
      "Buyer Message": o.buyer_message ?? "",
      // 买家个人信息（用户名/收件人/电话/详细地址）不导出
      "Buyer Username": "", "Recipient": "", "Phone #": "", "Zipcode": o.recipient_address?.postal_code ?? "",
      "Country": lv.get("L0") ?? "", "Region": lv.get("L1") ?? "", "Province": th ? (lv.get("L1") ?? "") : (lv.get("L2") ?? ""),
      "District": lv.get("L2") ?? "", "Municipality": lv.get("L3") ?? "", "Barangay": lv.get("L4") ?? "",
      "Detail Address": "", "Additional address information": "",
      "Payment Method": o.payment_method_name ?? "", "Weight(kg)": null, "Product Category": "", "Package ID": o.packages?.[0]?.id ?? "",
      "Seller Note": o.seller_note ?? "", "Checked Status": "", "Checked Marked by": "", "Order Channel": "", "Creator Handle": "",
    };
    return (th ? ORDER_COLUMNS_TH : ORDER_COLUMNS).map((c) => r[c] ?? null);
  });
}

async function exportOrders(shop: Shop, b: Record<string, unknown>, started: number): Promise<Chunk> {
  const win = monthWindow(shop, b.month);
  const th = (shop.region ?? "").toUpperCase() === "TH";
  const cur = (b.cursor ?? {}) as { page_token?: string; done?: number };
  let pageToken = cur.page_token ?? "", done = Number(cur.done ?? 0), total: number | null = null;
  const rows: Cell[][] = [];
  const errors: string[] = [];
  const warehouses = await warehouseNames(shop, errors);
  do {
    const r = await ttsCall<{ orders?: Order[]; next_page_token?: string; total_count?: number }>({
      method: "POST", path: "/order/202309/orders/search", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 100, sort_field: "create_time", sort_order: "ASC", page_token: pageToken },
      body: { create_time_ge: win.from, create_time_lt: win.to },
    });
    if (r.code !== 0) { errors.push(apiErr("orders/search", r)); break; }
    total = r.data?.total_count ?? total;
    const orders = r.data?.orders ?? [];
    const returns = await returnsFor(shop, orders.map((o) => o.id), errors);
    for (const o of orders) { rows.push(...orderRows(o, shop, th, { warehouses, returns })); done++; }
    pageToken = r.data?.next_page_token ?? "";
  } while (pageToken && Date.now() - started < SOFT_MS);
  return {
    kind: "orders", columns: th ? ORDER_COLUMNS_TH : ORDER_COLUMNS, rows,
    // 仓库/退货补充失败不中断导出（记在 errors 里），只有订单列表本身失败才停
    next_cursor: pageToken && !errors.some((e) => e.startsWith("orders/search")) ? { page_token: pageToken, done } : null,
    progress: { done, total, unit: "单" }, errors,
  };
}

// ═══ 2. 财务结算（订单维度）══════════════════════════════════════════════════
// 后台「订单详情」页签的列名；SKU ID/数量/商品名称/SKU 名称 在订单维度下留空（API 按 SKU 拆需逐单调用，月度量级不可行）。
// 映射按字段含义对照，未全部核验；末尾附 API 原始分项（api.*），供核对与后续修正映射。
type Tx = Record<string, unknown> & {
  id?: string; type?: string; order_id?: string; adjustment_id?: string; adjustment_order_id?: string; associated_order_id?: string;
  settlement_amount?: string; revenue_amount?: string; shipping_cost_amount?: string; fee_tax_amount?: string; adjustment_amount?: string;
  revenue_breakdown?: Record<string, string>; shipping_cost_breakdown?: Record<string, unknown>;
  fee_tax_breakdown?: { fee?: Record<string, string>; tax?: Record<string, string> }; supplementary_component?: Record<string, string>;
};
const TX_TYPE: Record<string, string> = {
  ORDER: "订单", PLATFORM_REIMBURSEMENT: "平台赔付", LOGISTICS_REIMBURSEMENT: "物流赔付", SHIPPING_FEE_ADJUSTMENT: "运费调整",
  CHARGE_BACK: "拒付", DEDUCTIONS_INCURRED_BY_SELLER: "商家扣款",
};
// [后台列名, 取值路径]；路径以 r./s./f./t./x./sx. 开头分别对应 revenue/shipping/fee/tax/supplementary/shipping.supplementary
const FIN_MAP: Array<[string, string]> = [
  ["享受商家折扣后小计", "calc.after_seller_discount"], ["享受折扣前小计", "r.subtotal_before_discount_amount"], ["商家折扣", "r.seller_discount_amount"],
  ["享受商家折扣后的退款小计", "calc.refund_after_seller_discount"], ["享受商家折扣前的退款小计", "r.refund_subtotal_before_discount_amount"],
  ["商家折扣退款", "r.seller_discount_refund_amount"], ["总费用", "calc.total_fee"],
  ["交易手续费", "f.transaction_fee_amount"], ["TikTok Shop 佣金费", "f.platform_commission_amount"], ["商家运费", "top.shipping_cost_amount"],
  ["实际运费", "s.actual_shipping_fee_amount"], ["平台运费减免", "sx.platform_shipping_fee_discount_amount"],
  ["买家支付运费", "sx.customer_shipping_fee"], ["实际退货运费", "s.return_shipping_fee_amount"],
  ["客户运费退款", "sx.refunded_customer_shipping_fee_amount"], ["运费补贴", "sx.shipping_fee_subsidy_amount"],
  ["Guarantee program reimbursement", "s.shipping_fee_guarantee_reimbursement"],
  ["联盟佣金", "f.affiliate_commission_amount"], ["联盟服务商佣金", "f.affiliate_partner_commission_amount"],
  ["联盟店铺广告佣金", "f.affiliate_ads_commission_amount"], ["联盟佣金保证金", "f.affiliate_commission_deposit"],
  ["联盟佣金退款", "f.affiliate_commission_release"], ["联盟服务商店铺广告佣金", "f.tap_shop_ads_commission"],
  ["SFP 服务费", "f.sfp_service_fee_amount"], ["奖金返现服务费", "f.bonus_cashback_service_fee_amount"],
  ["直播特别活动服务费", "f.live_specials_fee_amount"], ["超级优惠券服务费", "f.voucher_xtra_service_fee_amount"],
  ["EAMS 计划服务费", "f.external_affiliate_marketing_fee_amount"], ["秒杀服务费", "f.flash_sales_service_fee_amount"],
  ["TikTok PayLater 计划费用", "f.seller_paylater_handling_fee_amount"], ["物流服务费", "s.logistics_service_fee"],
  ["活动资源费", "f.campaign_resource_fee"], ["订单处理手续费", "f.fee_per_item_sold_amount"], ["GMV Max 优惠券", "f.gmv_max_coupon_fee"],
  ["SFR service fee", "f.refund_administration_fee_amount"], ["托管服务计划（销售税）", "f.platform_semi_managed_commission_fee_tax"],
  ["托管服务计划（每单费用）", "f.platform_semi_managed_commission_fee"], ["商家成长服务费", "f.seller_growth_fee_amount"],
  ["GMV Max 广告费", "f.gmv_max_ad_fee_amount"], ["Guarantee program fee", "f.shipping_fee_guarantee_service_fee"],
  ["调整金额", "top.adjustment_amount"],
];
// 同一接口字段各站点后台列名不同（2026-11-25 用手工财务表逐笔反推：TH 35549 笔、PH 63198 笔 100% 一致）。
// PH：物流服务费 = f.dynamic_commission_amount（finance-order 归 V/SFP）、订单处理手续费 = f.vn_fix_infrastructure_fee；
//   原先取 s.logistics_service_fee / f.fee_per_item_sold_amount，PH 数据里这两个字段从不出现 → 两列恒空（上轮遗漏）。
// TH：同两个字段叫 电商增长服务费 / 基础设施费，原先导出页没有这两列（上轮遗漏）。其他站点未核验，沿用原列名并补这两列。
const PH_FIN_PATH: Record<string, string> = { "物流服务费": "f.dynamic_commission_amount", "订单处理手续费": "f.vn_fix_infrastructure_fee" };
// TH 另缺：进口关税和增值税（finance-order 一级列「关税」来源）、PIT 前联盟佣金。
// 买家支付运费：原取 s.customer_paid_shipping_fee_amount（TH 35345/35549 笔一致、PH 无此字段），改 sx.customer_shipping_fee（两站点 100%）。
const NON_PH_EXTRA: Array<[string, string]> = [
  ["电商增长服务费", "f.dynamic_commission_amount"], ["基础设施费", "f.vn_fix_infrastructure_fee"],
  ["进口关税和增值税", "t.import_vat_amount"], ["扣除个人所得税（PIT）前的联盟佣金", "f.affiliate_commission_amount_before_pit"],
];
const isPhRegion = (shop: Shop) => (shop.region ?? "").toUpperCase().startsWith("PH");
const finMap = (shop: Shop): Array<[string, string]> =>
  isPhRegion(shop) ? FIN_MAP.map(([c, p]) => [c, PH_FIN_PATH[c] ?? p]) : [...FIN_MAP.slice(0, -1), ...NON_PH_EXTRA, FIN_MAP[FIN_MAP.length - 1]];
const FIN_TAIL: Array<[string, string]> = [
  ["客户付款", "x.customer_payment_amount"], ["客户退款", "x.customer_refund_amount"],
  ["商家共同赞助优惠券折扣", "x.seller_cofunded_discount_amount"], ["商家共同赞助优惠券折扣退款", "x.seller_cofunded_discount_refund_amount"],
  ["平台折扣", "x.platform_discount_amount"], ["平台折扣退款", "x.platform_discount_refund_amount"],
  ["平台共同赞助优惠券折扣", "x.platform_cofunded_discount_amount"], ["平台共同赞助优惠券折扣退款", "x.platform_cofunded_discount_refund_amount"],
  ["商家运费折扣", "sx.seller_shipping_fee_discount_amount"],
];
const FIN_HEAD = ["结算日期", "结算单 ID", "货币", "交易类型", "订单ID/调整单ID", "SKU ID", "数量", "商品名称", "SKU 名称", "结算总金额", "总收入"];
const API_GROUPS: Array<[string, (t: Tx) => Record<string, unknown> | undefined]> = [
  ["r", (t) => t.revenue_breakdown], ["s", (t) => t.shipping_cost_breakdown as Record<string, unknown> | undefined],
  ["sx", (t) => (t.shipping_cost_breakdown?.supplementary_component as Record<string, unknown> | undefined)],
  ["f", (t) => t.fee_tax_breakdown?.fee], ["t", (t) => t.fee_tax_breakdown?.tax], ["x", (t) => t.supplementary_component],
];

function txGet(t: Tx, path: string): Cell {
  const [g, k] = path.split(".");
  if (g === "top") return num(t[k]);
  if (g === "calc") {
    const r = t.revenue_breakdown ?? {};
    if (k === "after_seller_discount") return money(cents(r.subtotal_before_discount_amount) - Math.abs(cents(r.seller_discount_amount)));
    // 退款为负数：退款后小计 = 退款前小计（负）+ |商家折扣退款|。符号约定待用后台导出核对
    if (k === "refund_after_seller_discount") return money(cents(r.refund_subtotal_before_discount_amount) + Math.abs(cents(r.seller_discount_refund_amount)));
    if (k === "total_fee") return money(cents(t.fee_tax_amount) + cents(t.shipping_cost_amount));
  }
  const src = API_GROUPS.find(([n]) => n === g)?.[1](t);
  const v = src?.[k];
  return typeof v === "object" ? null : num(v);
}

function finRow(t: Tx, stmt: { id: string; time: number; currency: string }, shop: Shop, apiKeys: string[]): Cell[] {
  const isOrder = (t.type ?? "ORDER") === "ORDER";
  const head: Cell[] = [
    fmtStatementDate(stmt.time), stmt.id, stmt.currency, TX_TYPE[t.type ?? ""] ?? (t.type ?? ""),
    isOrder ? (t.order_id ?? "") : (t.adjustment_id ?? t.id ?? ""), "", null, "", "", num(t.settlement_amount), num(t.revenue_amount),
  ];
  const mid = finMap(shop).map(([, p]) => txGet(t, p));
  const rel = isOrder ? "" : (t.adjustment_order_id ?? t.associated_order_id ?? t.order_id ?? "");
  const tail = FIN_TAIL.map(([, p]) => txGet(t, p));
  const raw = apiKeys.map((k) => txGet(t, k));
  return [...head, ...mid, rel, ...tail, t.type ?? "", t.id ?? "", ...raw];
}

/** API 原始分项列（固定顺序，取文档里列出的全部数值字段） */
const API_KEYS: string[] = [
  ...["subtotal_before_discount_amount", "refund_subtotal_before_discount_amount", "seller_discount_amount", "seller_discount_refund_amount",
    "cod_service_fee_amount", "refund_cod_service_fee_amount", "distant_item_fee_amount"].map((k) => `r.${k}`),
  ...["actual_shipping_fee_amount", "international_leg_logistics_amount", "shipping_fee_discount_amount", "customer_paid_shipping_fee_amount",
    "return_shipping_fee_amount", "replacement_shipping_fee_amount", "exchange_shipping_fee_amount", "signature_confirmation_fee_amount",
    "shipping_insurance_fee_amount", "fbt_fulfillment_fee_reimbursement_amount", "return_shipping_label_fee_amount",
    "seller_self_shipping_service_fee_amount", "return_shipping_fee_paid_buyer_amount", "failed_delivery_subsidy_amount",
    "shipping_fee_guarantee_reimbursement", "fbt_free_shipping_fee_amount", "free_return_subsidy_amount", "distant_shipping_fee_amount",
    "shipping_app_service_fee_amount", "logistics_service_fee", "tiktok_shop_shipping_incentive_amount"].map((k) => `s.${k}`),
  ...["platform_shipping_fee_discount_amount", "promo_shipping_incentive_amount", "shipping_fee_subsidy_amount", "seller_shipping_fee_discount_amount",
    "customer_shipping_fee_offset_amount", "fbm_shipping_cost_amount", "fbt_shipping_cost_amount", "return_refund_subsidy_amount",
    "refunded_customer_shipping_fee_amount", "customer_shipping_fee", "refund_customer_shipping_fee"].map((k) => `sx.${k}`),
  ...["platform_commission_amount", "referral_fee_amount", "refund_administration_fee_amount", "transaction_fee_amount",
    "credit_card_handling_fee_amount", "affiliate_commission_amount", "affiliate_commission_amount_before_pit", "affiliate_partner_commission_amount",
    "affiliate_ads_commission_amount", "sfp_service_fee_amount", "live_specials_fee_amount", "bonus_cashback_service_fee_amount",
    "mall_service_fee_amount", "voucher_xtra_service_fee_amount", "flash_sales_service_fee_amount", "cofunded_promotion_service_fee_amount",
    "pre_order_service_fee_amount", "tsp_commission_amount", "dt_handling_fee_amount", "epr_pob_service_fee_amount",
    "seller_paylater_handling_fee_amount", "fee_per_item_sold_amount", "cofunded_creator_bonus_amount", "dynamic_commission_amount",
    "external_affiliate_marketing_fee_amount", "affiliate_commission_deposit", "affiliate_commission_release", "tap_shop_ads_commission",
    "shipping_fee_guarantee_service_fee", "campaign_resource_fee", "platform_special_service_fee_amount", "smart_promotion_fee_amount",
    "gmv_max_ad_fee_amount", "platform_semi_managed_commission_fee", "platform_semi_managed_commission_fee_tax", "seller_growth_fee_amount",
    "gmv_max_coupon_fee", "new_customer_growth_package_fee", "target_product_gmv_growth_package_fee", "store_gmv_growth_package_fee",
    "auto_post_shoppable_video_commission_fee"].map((k) => `f.${k}`),
  ...["vat_amount", "import_vat_amount", "customs_duty_amount", "sst_amount", "gst_amount", "local_vat_amount", "pit_amount"].map((k) => `t.${k}`),
  ...["customer_payment_amount", "customer_refund_amount", "platform_discount_amount", "platform_discount_refund_amount",
    "seller_cofunded_discount_amount", "seller_cofunded_discount_refund_amount", "platform_cofunded_discount_amount",
    "platform_cofunded_discount_refund_amount"].map((k) => `x.${k}`),
  "top.shipping_cost_amount", "top.fee_tax_amount", "top.adjustment_amount",
];
export const finColumns = (shop: Shop) => [
  ...FIN_HEAD, ...finMap(shop).map(([c]) => c), "相关订单 ID", ...FIN_TAIL.map(([c]) => c), "API交易类型", "API交易ID", ...API_KEYS.map((k) => `api.${k}`),
];

type Stmt = {
  id: string; statement_time?: number; create_time?: number; currency?: string; settlement_amount?: string; revenue_amount?: string;
  fee_amount?: string; adjustment_amount?: string; shipping_cost_amount?: string; payment_id?: string; payment_status?: string;
};
type FinCursor = { stmts: Array<{ id: string; time: number; currency: string }>; idx: number; page_token: string; done: number };

async function exportFinance(shop: Shop, b: Record<string, unknown>, started: number): Promise<Chunk> {
  const win = statementMonthWindow(b.month);
  const errors: string[] = [];
  let cur = b.cursor as FinCursor | undefined;
  let statements: Cell[][] | undefined;
  if (!cur) {
    // 首片：列出本月全部结算单（= 后台「对账单」页签）
    const list: Stmt[] = [];
    let tok = "";
    do {
      const r = await ttsCall<{ statements?: Stmt[]; next_page_token?: string }>({
        method: "GET", path: "/finance/202309/statements", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
        query: { statement_time_ge: win.from, statement_time_lt: win.to, page_size: 100, sort_field: "statement_time", sort_order: "ASC", page_token: tok },
      });
      if (r.code !== 0) { errors.push(apiErr("statements", r)); break; }
      list.push(...(r.data?.statements ?? []));
      tok = r.data?.next_page_token ?? "";
    } while (tok);
    statements = list.map((s) => [
      fmtStatementDate(s.statement_time ?? s.create_time), s.id, num(s.settlement_amount), num(s.revenue_amount), num(s.fee_amount),
      num(s.adjustment_amount), num(s.shipping_cost_amount), s.payment_id ?? "", s.payment_status ?? "", s.currency ?? "",
    ]);
    cur = { stmts: list.map((s) => ({ id: s.id, time: Number(s.statement_time ?? s.create_time ?? 0), currency: s.currency ?? "" })), idx: 0, page_token: "", done: 0 };
  }
  const rows: Cell[][] = [];
  while (cur.idx < cur.stmts.length && Date.now() - started < SOFT_MS && !errors.length) {
    const st = cur.stmts[cur.idx];
    const r = await ttsCall<{ transactions?: Tx[]; next_page_token?: string }>({
      method: "GET", path: `/finance/202501/statements/${st.id}/statement_transactions`, accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 100, sort_field: "order_create_time", sort_order: "ASC", page_token: cur.page_token },
    });
    if (r.code !== 0) { errors.push(apiErr(`statement_transactions ${st.id}`, r)); break; }
    for (const t of r.data?.transactions ?? []) rows.push(finRow(t, st, shop, API_KEYS));
    cur.page_token = r.data?.next_page_token ?? "";
    if (!cur.page_token) { cur.idx++; cur.done++; }
  }
  const more = cur.idx < cur.stmts.length && !errors.length;
  return {
    kind: "finance", columns: finColumns(shop), rows, next_cursor: more ? { ...cur } : null,
    progress: { done: cur.done, total: cur.stmts.length, unit: "张结算单" },
    meta: statements
      ? { statement_columns: ["结算日期", "结算单 ID", "结算总金额", "总收入", "总费用", "调整", "运费", "付款 ID", "付款状态", "货币"], statements }
      : undefined,
    errors,
  };
}

// ═══ 3. 商品 + 活动价 ═══════════════════════════════════════════════════════
const PRODUCT_FIXED: Array<[string, string]> = [
  ["product_id", "商品 ID"], ["category", "类目"], ["product_name", "商品名称"], ["product_status", "商品状态"], ["gtin_type", "商品识别码类型"], ["gtin_code", "商品识别码"], ["sku_id", "SKU ID"],
  ["variation_value", "变体选项"], ["product_description", "商品描述"], ["brand", "品牌"], ["price", "零售价（本地币种）"],
  ["pre_order_time", "预售: 处理时长"], ["seller_sku", "商家 SKU"], ["parcel_weight", "包裹重量(g)"], ["parcel_length", "包裹长度(cm)"],
  ["parcel_width", "包裹宽度(cm)"], ["parcel_height", "包裹高度(cm)"], ["cod", "您可以选择商品是否支持货到付款"], ["main_image", "主图"],
  ["image_2", "图片 2"], ["image_3", "图片 3"], ["image_4", "图片 4"], ["image_5", "图片 5"], ["image_6", "图片 6"], ["image_7", "图片 7"],
  ["image_8", "商品图片 8"], ["image_9", "商品图片 9"], ["size_chart", "尺码表"], ["special_product_listing_type", "销售形式"],
];
// 起拍价、商品属性列不导出（负责人 2026-12-03：用不到）
// 单 SKU 商品接口不返回销售属性，后台导出写站点语言的「默认」；JP/MX/US/PHL 无样本，暂按 Default（未核验）
const DEFAULT_VARIATION: Record<string, string> = { MY: "lalai", TH: "ค่าเริ่มต้น", VN: "mặc định" };
const PRODUCT_STATUS: Record<string, string> = { ACTIVATE: "在售(1)", SELLER_DEACTIVATED: "已下架", PLATFORM_DEACTIVATED: "平台下架", DRAFT: "草稿", PENDING: "审核中", FAILED: "审核失败", FREEZE: "冻结", DELETED: "已删除" };
type Img = { urls?: string[] };
type ProductDetail = {
  id: string; title?: string; status?: string; description?: string; is_cod_allowed?: boolean; selling_format?: string;
  brand?: { id?: string; name?: string }; category_chains?: Array<{ id?: string; local_name?: string; is_leaf?: boolean }>;
  main_images?: Img[]; size_chart?: { image?: Img; template?: { id?: string } };
  package_weight?: { unit?: string; value?: string }; package_dimensions?: { unit?: string; length?: string; width?: string; height?: string };
  skus?: Array<{
    id?: string; seller_sku?: string; price?: { sale_price?: string };
    // MX 等站点可按 SKU 设包裹重量/尺寸；有就用 SKU 的，否则用商品级
    package_weight?: { unit?: string; value?: string }; package_dimensions?: { unit?: string; length?: string; width?: string; height?: string };
    sales_attributes?: Array<{ value_name?: string }>;
    identifier_code?: { code?: string; type?: string };
    pre_sale?: { fulfillment_type?: { handling_duration_days?: number } };
  }>;
};
type ProdCursor = { phase: "list" | "detail"; page_token: string; ids: string[]; idx: number; prices?: Record<string, string> };

function grams(w?: { unit?: string; value?: string }): Cell {
  if (!w?.value) return null;
  const v = Number(w.value);
  return w.unit === "GRAM" ? v : w.unit === "POUND" ? Math.round(v * 453.592) : Math.round(v * 1000 * 100) / 100;
}

async function activityPrices(shop: Shop, activityId: string, errors: string[]) {
  const prices: Record<string, string> = {};
  let title = "";
  if (!activityId) return { prices, title };
  const r = await ttsCall<{ title?: string; product_level?: string; products?: Array<{ id?: string; activity_price?: { amount?: string }; skus?: Array<{ id?: string; activity_price?: { amount?: string } }> }> }>({
    method: "GET", path: `/promotion/202309/activities/${activityId}`, accessToken: shop.access_token, shopCipher: shop.shop_cipher,
  });
  if (r.code !== 0) { errors.push(apiErr(`活动 ${activityId}`, r)); return { prices, title }; }
  title = r.data?.title ?? "";
  for (const p of r.data?.products ?? []) {
    // VARIATION 级活动价在 sku 上；PRODUCT 级在商品上（key 用 p:<product_id>）
    for (const s of p.skus ?? []) if (s.id && s.activity_price?.amount) prices[s.id] = s.activity_price.amount;
    if (p.id && p.activity_price?.amount) prices[`p:${p.id}`] = p.activity_price.amount;
  }
  return { prices, title };
}

async function exportProducts(shop: Shop, b: Record<string, unknown>, started: number): Promise<Chunk> {
  const errors: string[] = [];
  const activityId = String(b.activity_id ?? "").trim();
  if (activityId && !/^\d+$/.test(activityId)) bad("activity_id 只能是数字");
  const status = String(b.status ?? "ACTIVATE");
  let cur = b.cursor as ProdCursor | undefined;
  let meta: Record<string, unknown> | undefined;
  if (!cur) {
    const ap = await activityPrices(shop, activityId, errors);
    cur = { phase: "list", page_token: "", ids: [], idx: 0, prices: ap.prices };
    meta = { activity_id: activityId, activity_title: ap.title, activity_sku_count: Object.keys(ap.prices).length };
  }
  // 阶段一：列出全部商品 ID
  let fatal = errors.length > 0;
  while (cur.phase === "list" && Date.now() - started < SOFT_MS && !fatal) {
    const r = await ttsCall<{ products?: Array<{ id: string; status?: string }>; next_page_token?: string }>({
      method: "POST", path: "/product/202502/products/search", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 100, page_token: cur.page_token }, body: status === "ALL" ? {} : { status },
    });
    if (r.code !== 0) { errors.push(apiErr("products/search", r)); fatal = true; break; }
    // ALL 不要已删除商品（省掉逐个取详情）
    cur.ids.push(...(r.data?.products ?? []).filter((p) => status !== "ALL" || p.status !== "DELETED").map((p) => p.id));
    cur.page_token = r.data?.next_page_token ?? "";
    if (!cur.page_token) cur.phase = "detail";
  }
  // 阶段二：逐个取商品详情，展开成 SKU 行
  const rows: Cell[][] = [];
  const defVar = DEFAULT_VARIATION[(shop.region ?? "").toUpperCase()] ?? "Default";
  const prices = cur.prices ?? {};
  while (cur.phase === "detail" && cur.idx < cur.ids.length && Date.now() - started < SOFT_MS && !fatal) {
    const pid = cur.ids[cur.idx];
    const r = await ttsCall<ProductDetail>({
      method: "GET", path: `/product/202309/products/${pid}`, accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { locale: "zh-CN" },
    });
    cur.idx++;
    if (r.code !== 0 || !r.data) { errors.push(apiErr(`product ${pid}`, r)); continue; } // 单个商品失败不中断，记入 errors
    const p = r.data;
    const leaf = (p.category_chains ?? []).find((c) => c.is_leaf) ?? p.category_chains?.at(-1);
    const imgs = (p.main_images ?? []).map((i) => i.urls?.[0] ?? "");
    for (const s of p.skus ?? []) {
      const dim = s.package_dimensions?.length ? s.package_dimensions : p.package_dimensions;
      const variation = (s.sales_attributes ?? []).map((a) => a.value_name ?? "").filter(Boolean).join(", ");
      const act = (s.id && prices[s.id]) ?? prices[`p:${p.id}`] ?? null;
      const fixed: Record<string, Cell> = {
        product_id: p.id, category: leaf ? `${leaf.local_name ?? ""} (${leaf.id ?? ""})` : "", product_name: p.title ?? "",
        product_status: PRODUCT_STATUS[p.status ?? ""] ?? (p.status ?? ""), sku_id: s.id ?? "",
        gtin_type: s.identifier_code?.type ?? "", gtin_code: s.identifier_code?.code ?? "",
        variation_value: variation || ((p.skus ?? []).length === 1 ? defVar : ""), product_description: p.description ?? "",
        brand: p.brand?.name ? `${p.brand.name} (${p.brand.id ?? ""})` : "", price: num(s.price?.sale_price),
        pre_order_time: s.pre_sale?.fulfillment_type?.handling_duration_days ?? null, seller_sku: s.seller_sku ?? "",
        parcel_weight: grams(s.package_weight?.value ? s.package_weight : p.package_weight), parcel_length: num(dim?.length), parcel_width: num(dim?.width), parcel_height: num(dim?.height),
        cod: p.is_cod_allowed ? "Y" : "", // 后台导出不支持货到付款时留空，不写 N
        main_image: imgs[0] ?? "", image_2: imgs[1] ?? "", image_3: imgs[2] ?? "", image_4: imgs[3] ?? "", image_5: imgs[4] ?? "",
        image_6: imgs[5] ?? "", image_7: imgs[6] ?? "", image_8: imgs[7] ?? "", image_9: imgs[8] ?? "",
        size_chart: p.size_chart?.template?.id ?? p.size_chart?.image?.urls?.[0] ?? "",
        special_product_listing_type: p.selling_format === "AUCTION" ? "Live auction" : "Fixed price",
      };
      rows.push([...PRODUCT_FIXED.map(([k]) => fixed[k] ?? null), num(act)]);
    }
  }
  const more = !fatal && (cur.phase === "list" || cur.idx < cur.ids.length);
  return {
    kind: "products",
    columns: [...PRODUCT_FIXED.map(([k]) => k), "活动价"],
    rows, next_cursor: more ? { ...cur } : null,
    progress: { done: cur.idx, total: cur.phase === "detail" ? cur.ids.length : null, unit: "个商品" },
    meta: { ...(meta ?? {}), fixed_labels: PRODUCT_FIXED.map(([, l]) => l) },
    errors,
  };
}

// ═══ 4. 联盟订单 ═══════════════════════════════════════════════════════════
const AFF_STATUS: Record<string, string> = { AWAITINGPAYMENT: "客户未付款", TOSETTLE: "待确认", SETTLED: "已结算", INELIGIBLE: "不符合条件", UNKNOWN: "未知" };
const CONTENT: Record<string, string> = { VIDEO: "视频", LIVE: "直播", SHOP: "商品橱窗", PRE_LIVE: "直播预告", PROMOTION_PAGE: "外部流量计划", LINKSHARE: "外部流量计划" };
export const AFF_CREATOR_COLUMNS = [
  "订单 ID", "商品 ID", "商品名称 ", "SKU ID", "商品价格", "支付金额", "货币单位", "下单件数", "已全部退货或全额退款", "付款方式", "订单状态",
  "达人用户名", "内容形式", "轮播", "内容ID", "commission model", "PIT 预扣税率", "预计 PIT", "实际 PIT", "标准佣金率", "预估计佣金额",
  "预计标准佣金付款", "实际计佣金额", "实际佣金", "店铺广告佣金率", "预计店铺广告佣金付款", "实际店铺广告佣金付款", "预估合资达人奖金",
  "实际合资达人奖金", "创建时间", "支付时间", "订单送达时间", "佣金结算时间", "平台",
];
export const AFF_PARTNER_COLUMNS = [
  "订单 ID", "商品 ID", "商品名称 ", "Sku Id", "商品价格", "支付金额", "货币单位", "下单件数", "已全部退货或全额退款", "付款方式", "订单状态",
  "预估计佣金额", "实际计佣金额", "佣金率 (%)", "预估佣金", "实际佣金", "店铺广告佣金率", "预计店铺广告佣金付款", "实际店铺广告佣金付款",
  "联盟团长活动 ID", "联盟团长ID", "联盟团长名称", "联盟团长佣金率", "预估联盟团长佣金", "实际联盟团长佣金", "创建时间", "支付时间",
  "订单送达时间", "佣金结算时间", "平台", "轮播",
];
type AffSku = Record<string, unknown> & {
  sku_id?: string; product_id?: string; settlement_status?: string; campaign_id?: string; creator_username?: string; quantity?: number;
  content_type?: string; content_id?: string; commission_model?: string; commission_rate?: number | string; partner_commission_rate?: number | string;
  shop_ads_commission_rate?: number | string; fully_return?: string; is_carousel?: boolean | string; sku_name?: string;
  price?: { amount?: string; currency?: string };
};
type AffOrder = { id: string; create_time?: number; delivery_time?: number; skus?: AffSku[] };
type OrderInfo = { paid_time?: number; is_cod?: boolean; names: Record<string, string>; pay: Record<string, number> };

/** 用订单详情补 商品名称 / 付款方式 / 支付时间 / 支付金额（联盟订单接口不返回这些字段） */
async function orderInfo(shop: Shop, ids: string[], errors: string[]): Promise<Map<string, OrderInfo>> {
  const out = new Map<string, OrderInfo>();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await ttsCall<{ orders?: Order[] & Array<{ is_cod?: boolean }> }>({
      method: "GET", path: "/order/202309/orders", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { ids: ids.slice(i, i + 50).join(",") },
    });
    if (r.code !== 0) { errors.push(apiErr("orders detail", r)); continue; }
    for (const o of (r.data?.orders ?? []) as Array<Order & { is_cod?: boolean }>) {
      const names: Record<string, string> = {}, pay: Record<string, number> = {};
      for (const li of o.line_items ?? []) {
        if (li.sku_id) { names[li.sku_id] = li.product_name ?? ""; pay[li.sku_id] = (pay[li.sku_id] ?? 0) + cents(li.sale_price); }
      }
      out.set(o.id, { paid_time: o.paid_time, is_cod: o.is_cod, names, pay });
    }
  }
  return out;
}

async function exportAffiliate(shop: Shop, b: Record<string, unknown>, started: number): Promise<Chunk> {
  const win = monthWindow(shop, b.month);
  const cur = (b.cursor ?? {}) as { page_token?: string; done?: number };
  let pageToken = cur.page_token ?? "", done = Number(cur.done ?? 0), total: number | null = null;
  const errors: string[] = [];
  const rows: Cell[][] = [];
  do {
    const r = await ttsCall<{ orders?: AffOrder[]; next_page_token?: string; total_count?: number }>({
      method: "POST", path: "/affiliate_seller/202410/orders/search", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 100, page_token: pageToken }, body: { create_time_ge: win.from, create_time_lt: win.to },
    });
    if (r.code !== 0) { errors.push(apiErr("affiliate orders/search", r)); break; }
    total = r.data?.total_count ?? total;
    const orders = r.data?.orders ?? [];
    const info = await orderInfo(shop, orders.map((o) => o.id), errors);
    for (const o of orders) {
      done++;
      const oi = info.get(o.id);
      for (const s of o.skus ?? []) {
        const partner = Boolean(s.campaign_id) || Number(s.partner_commission_rate ?? 0) > 0;
        const st = AFF_STATUS[String(s.settlement_status ?? "").toUpperCase().replace(/[^A-Z]/g, "")] ?? (s.settlement_status ?? "");
        const payAmt = oi?.pay[s.sku_id ?? ""];
        const v: Record<string, Cell> = {
          "订单 ID": o.id, "商品 ID": s.product_id ?? "", "商品名称 ": oi?.names[s.sku_id ?? ""] ?? "", "SKU ID": s.sku_id ?? "", "Sku Id": s.sku_id ?? "",
          "商品价格": num(s.price?.amount), "支付金额": payAmt === undefined ? null : money(payAmt), "货币单位": s.price?.currency ?? "",
          "下单件数": num(s.quantity), "已全部退货或全额退款": /^y/i.test(String(s.fully_return ?? "")) ? "是" : "否",
          "付款方式": oi?.is_cod === undefined ? "" : oi.is_cod ? "货到付款" : "非货到付款", "订单状态": st,
          "达人用户名": s.creator_username ?? "", "内容形式": CONTENT[String(s.content_type ?? "")] ?? (s.content_type ?? ""),
          "轮播": String(s.is_carousel ?? "").toLowerCase() === "true" ? "是" : "", "内容ID": s.content_id ?? "",
          "commission model": String(s.commission_model ?? "").toLowerCase(),
          "PIT 预扣税率": null, "预计 PIT": null, "实际 PIT": null,
          "标准佣金率": pct(s.commission_rate), "佣金率 (%)": pct(s.commission_rate),
          "预估计佣金额": amt(s.estimated_commission_base), "预计标准佣金付款": amt(s.estimated_paid_commission), "预估佣金": amt(s.estimated_paid_commission),
          "实际计佣金额": amt(s.actual_commission_base), "实际佣金": amt(s.actual_paid_commission),
          "店铺广告佣金率": pct(s.shop_ads_commission_rate), "预计店铺广告佣金付款": amt(s.estimated_paid_shop_ads_commission),
          "实际店铺广告佣金付款": amt(s.actual_paid_shop_ads_commission),
          "预估合资达人奖金": amt(s.estimated_cofunded_creator_bonus_amount), "实际合资达人奖金": amt(s.actual_cofunded_creator_bonus_amount),
          "联盟团长活动 ID": s.campaign_id ?? "", "联盟团长ID": "", "联盟团长名称": "", "联盟团长佣金率": pct(s.partner_commission_rate),
          "预估联盟团长佣金": amt(s.estimated_paid_partner_commission), "实际联盟团长佣金": amt(s.actual_paid_partner_commission),
          "创建时间": fmtTime(o.create_time, shop), "支付时间": fmtTime(oi?.paid_time, shop), "订单送达时间": fmtTime(o.delivery_time, shop),
          "佣金结算时间": "", "平台": "",
        };
        const cols = partner ? AFF_PARTNER_COLUMNS : AFF_CREATOR_COLUMNS;
        rows.push([partner ? "partner" : "creator", ...cols.map((c) => v[c] ?? null)]);
      }
    }
    pageToken = r.data?.next_page_token ?? "";
  } while (pageToken && Date.now() - started < SOFT_MS && !errors.some((e) => e.startsWith("affiliate")));
  const fatal = errors.some((e) => e.startsWith("affiliate"));
  return {
    kind: "affiliate", columns: ["__group", "...按 group 取 meta.creator_columns / meta.partner_columns"], rows,
    next_cursor: pageToken && !fatal ? { page_token: pageToken, done } : null,
    progress: { done, total, unit: "单" },
    meta: { creator_columns: AFF_CREATOR_COLUMNS, partner_columns: AFF_PARTNER_COLUMNS },
    errors,
  };
}

// ═══ 5. 申样审核数据（只读，不调审样接口）══════════════════════════════════
// 只返回原始数据，审核意见由前端按负责人勾选的条件计算（src/lib/sampleAdvice.ts）。
// - 历史发样：读飞书建联表的每晚缓存 connection_material_registry（与「发样及素材统计」同源），不再逐个调 TikTok 接口
// - 商家 SKU：sku_product_map（飞书「SKU匹配表-TK」每晚同步）
// - GMV 折美元：gmv_exchange_rates（设置 → 汇率设置）
type SampleApp = {
  id?: string; status?: string; shipment_expiration_time?: number; commission_rate?: string | number; is_approvable?: boolean; disapprovable_reasons?: string[];
  fulfillment_status?: string; order_id?: string; tracking_number?: string; partner_name?: string; approve_expiration_time?: number;
  creator?: { creator_open_id?: string; username?: string; nickname?: string; follower_count?: number; avatar_url?: string; gmv?: { amount?: string; currency?: string };
    content_count?: number; fulfillment_percentage?: string | number; ec_video_view?: number };
  product?: { id?: string; title?: string; sku_id?: string; sku_name?: string };
  create_time?: number; update_time?: number;
};
/** 接口申样单状态 → 发样历史里的状态；不在表里的（待审 / 拒绝 / 撤回 / 卖家未发货取消）不算发样 */
const API_SAMPLE_ST: Record<string, string> = {
  // 1218.685：接口文档里已批待发是 AWAITING_SHIPMENT（上轮遗漏：只认 APPROVED，可能把已批待发的单漏出发样历史）；APPROVED 保留兼容
  APPROVED: "已批待发", AWAITING_SHIPMENT: "已批待发", SHIPPED: "已寄出", CONTENT_PENDING: "拍摄中", COMPLETED: "已出素材",
  UNFULFILL_CANCELLED: "未出素材", UNFULFILLABLE_CANCELLED: "无法履约",
};
const skuKey = (v: string) => v.toLowerCase().replace(/[\s_]/g, "");
export const SAMPLE_COLUMNS = [
  "申样单 ID", "申请状态", "达人用户名", "达人昵称", "TikTok用户ID", "creator_open_id", "头像", "粉丝数", "达人GMV(本币)", "GMV币种", "达人GMV(USD)",
  "达人销量(件)", "带货内容数", "平台履约率(%)", "带货率(post_rate)", "电商视频平均播放", "近30天发视频数(中位)",
  "建联表发样次数", "建联表有VID次数", "建联表未出素材次数", "最近发样日", "建联同事", "建联表明细",
  "商品 ID", "商品名称", "SKU ID", "SKU 名称", "商家SKU", "申请佣金率", "平台可审批", "不可审批原因", "服务商", "审核截止时间",
  "归因BD", "归因依据", "最近互动日", "最近互动", "站点", "审核截止戳", "达人详情", "接口发样未登记",
];
type Money = { amount?: string; currency?: string };
type Dist = { key?: string; content_type?: string; category_id?: string; value?: string }[];
type Perf = {
  units_sold?: number; post_rate?: number | string; avg_ec_video_play_count?: number; profile_tt_uri?: string;
  gpm?: Money; video_gpm?: Money; ec_video_count?: number; promoted_product_num?: number; brand_collaboration_count?: number;
  ec_video_engagement_rate?: string; avg_ec_video_like_count?: number; avg_ec_video_comment_count?: number; avg_ec_video_share_count?: number;
  avg_commission_rate?: number | string; rating?: number | string; gmv_range?: { formatted_range?: string }; avg_gmv_per_buyer_range?: { formatted_range?: string };
  content_gmv_distribution?: Dist; follower_gender?: Dist; follower_age?: Dist; category_gmv_distribution?: Dist;
  creator_profile?: { video_publish_cnt_30d_med?: number; creator_level?: number; sample_score?: number; creator_fulfillment_score_90d?: number; is_rising_star?: boolean };
};
/** 1216.632：达人广场接口里页面悬停用的字段（同一次调用，不加请求）；缺的字段不输出 */
function perfDetail(p: Perf | undefined): string {
  if (!p) return "";
  const share = (d: Dist | undefined, k: string) => {
    const x = (d ?? []).find((e) => (e.key ?? e.content_type) === k)?.value;
    return x === undefined ? undefined : Math.round(Number(x) * 1000) / 10;
  };
  const top = (d: Dist | undefined) => [...(d ?? [])].sort((a, b) => Number(b.value) - Number(a.value))[0];
  const age = top(p.follower_age);
  const cat = top((p.category_gmv_distribution ?? []).filter((e) => e.category_id !== "-1"));
  const o: Record<string, unknown> = {
    lv: p.creator_profile?.creator_level, sample: p.creator_profile?.sample_score, ful90: p.creator_profile?.creator_fulfillment_score_90d,
    rising: p.creator_profile?.is_rising_star || undefined,
    vgpm: p.video_gpm?.amount !== undefined ? Number(p.video_gpm.amount) : undefined, gpmCur: p.video_gpm?.currency ?? p.gpm?.currency,
    vids: p.ec_video_count, prods: p.promoted_product_num, brands: p.brand_collaboration_count,
    video: share(p.content_gmv_distribution, "video_gmv"), live: share(p.content_gmv_distribution, "live_gmv"), card: share(p.content_gmv_distribution, "showcase_gmv"),
    cat: cat ? { id: cat.category_id, pct: Math.round(Number(cat.value) * 1000) / 10 } : undefined,
    female: share(p.follower_gender, "female"), male: share(p.follower_gender, "male"),
    age: age ? { k: age.key, pct: Math.round(Number(age.value) * 1000) / 10 } : undefined,
    eng: p.ec_video_engagement_rate, like: p.avg_ec_video_like_count, cmt: p.avg_ec_video_comment_count, shr: p.avg_ec_video_share_count,
    comm: p.avg_commission_rate, rating: p.rating, gmvRange: p.gmv_range?.formatted_range, aov: p.avg_gmv_per_buyer_range?.formatted_range,
  };
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null || o[k] === "") delete o[k];
  return Object.keys(o).length ? JSON.stringify(o) : "";
}
const REGION_CURRENCY: Record<string, string> = { PH: "PHP", TH: "THB", VN: "VND", MY: "MYR", SG: "SGD", MX: "MXN", JP: "JPY", US: "USD", ID: "IDR", BR: "BRL" };
/** 发样超过多少天仍没有 VID 才算「未出素材」（刚发的样还在拍） */
const UNFULFILLED_AFTER_DAYS = 14;

async function usdRates(): Promise<Map<string, number>> {
  const { data, error } = await admin().from("gmv_exchange_rates").select("currency,usd_rate,enabled");
  if (error) throw error;
  return new Map((data ?? []).filter((r: { enabled: boolean }) => r.enabled).map((r: { currency: string; usd_rate: number }) => [r.currency.toUpperCase(), Number(r.usd_rate)]));
}

async function exportSamples(shop: Shop, b: Record<string, unknown>, started: number): Promise<Chunk> {
  const status = String(b.status ?? "PENDING");
  // lite（1216.634，每日快过期推荐批准飞书用）：不逐达人调达人广场 / 申样历史接口，只用申样单本身 + 库内建联表 / 归属表
  const lite = b.lite === true;
  const cur = (b.cursor ?? {}) as { page_token?: string; done?: number };
  let pageToken = cur.page_token ?? "", done = Number(cur.done ?? 0), total: number | null = null;
  const rows: Cell[][] = [];
  const errors: string[] = [];
  const T = { accessToken: shop.access_token, shopCipher: shop.shop_cipher };
  const region = (shop.region ?? "").toUpperCase();
  // 站点：非 sea 应用的店铺按应用代号（mx-ar → MX-AR、ph2 → PH2），与建联表 C 列一致。
  // 上轮遗漏（1215.629 修）：此前用 region，MX 三店 region 都是 MX，建联表里是 MX-AR/MX-NE/MX-SJ → 历史全 0。
  const site = siteOfShop(shop);
  const pool = site.startsWith("PH") ? ["PH", "PH2", "PHL"] : [site];
  const rates = await usdRates();
  const missingCur = new Set<string>(); // GMV 有值但「汇率设置」里没有该币种（或未启用）
  const cutoff = new Date(Date.now() - UNFULFILLED_AFTER_DAYS * 86400_000).toISOString().slice(0, 10);
  do {
    const r = await ttsCall<{ sample_applications?: SampleApp[]; next_page_token?: string; total_count?: number }>({
      ...T, method: "POST", path: "/affiliate_seller/202508/sample_applications/search",
      query: { page_size: 50, page_token: pageToken }, body: status === "ALL" ? {} : { status },
    });
    if (r.code !== 0) { errors.push(apiErr("sample_applications/search", r)); break; }
    total = r.data?.total_count ?? total;
    const apps = r.data?.sample_applications ?? [];
    const handles = [...new Set(apps.map((a) => normHandle(a.creator?.username ?? "")).filter(Boolean))];
    const skuIds = [...new Set(apps.map((a) => a.product?.sku_id ?? "").filter(Boolean))];
    // 建联表历史（同站点池）：handle 大小写/@ 不敏感
    // src：飞书 = 只在建联表；接口 = 只在 TikTok 申样单（BD 没登记）；两边 = 同一次发样两边都有（1216.632）
    type HistItem = { key?: string; d: string; sku: string; staff: string; vid: string; post: string; vids?: { v: string; p: string }[]; st: string; src: "飞书" | "接口" | "两边"; api?: string };
    type Hist = { n: number; vid: number; open: number; last: string; staff: Set<string>; items: HistItem[]; act: string; actType: string; api: number };
    const hist = new Map<string, Hist>();
    if (handles.length) {
      const { data, error } = await admin().from("connection_material_registry")
        .select("handle,country,sample_date,vid,staff_name,source_type,sku,post_date,register_date").eq("source_type", "BD").in("country", pool)
        // 大小写不敏感精确匹配（ilike 不带通配符），兼容表里带 @ 的写法
        .or(handles.flatMap((h) => [`handle.ilike."${h}"`, `handle.ilike."@${h}"`]).join(","))
        .limit(10000);
      if (error) errors.push(`建联表缓存：${error.message}`);
      const want = new Set(handles);
      for (const x of (data ?? []) as Array<{ handle: string; sample_date: string | null; vid: string; staff_name: string; sku: string | null; post_date: string | null; register_date: string | null }>) {
        const h = normHandle(x.handle);
        if (!want.has(h) || !x.sample_date) continue;
        const a = hist.get(h) ?? { n: 0, vid: 0, open: 0, last: "", staff: new Set<string>(), items: [], act: "", actType: "", api: 0 };
        // 最近互动 = 归因保护期用的接触日（1219 与引擎同口径）：发样（B 发样日期）或回素材（N 登记日期）；
        // 不再用 O 发布日期顶替没填的登记日期，接口里 BD 没登记的发样也不算（归因不认，保护期不续）
        if (x.sample_date > a.act) { a.act = x.sample_date; a.actType = `发样 · ${x.staff_name}`; }
        const back = x.vid ? (x.register_date ?? "") : "";
        if (back && back >= a.act) { a.act = back; a.actType = `回素材 · ${x.staff_name}`; }
        // 1216.635：建联表一个 VID 一行 → 同一次发样（发样日 + SKU + 同事）合并成一条，VID 列表挂在下面；
        // 次数按发样算（上轮遗漏：原来按行算，一次发样回 3 条素材记成发样 3 / 出素材 3）
        const key = `${x.sample_date}|${(x.sku ?? "").trim().toLowerCase()}|${x.staff_name}`;
        let it = a.items.find((y) => y.key === key);
        if (!it) {
          it = { key, d: x.sample_date, sku: x.sku ?? "", staff: x.staff_name, vid: "", post: "", vids: [], st: "", src: "飞书" };
          a.items.push(it);
        }
        if (x.vid && !it.vids!.some((v) => v.v === x.vid)) it.vids!.push({ v: x.vid, p: x.post_date ?? "" });
        if (x.sample_date > a.last) a.last = x.sample_date;
        a.staff.add(x.staff_name);
        hist.set(h, a);
      }
      for (const a of hist.values()) {
        for (const it of a.items) {
          it.vids!.sort((p, q) => (p.p < q.p ? 1 : -1));
          it.vid = it.vids![0]?.v ?? ""; it.post = it.vids![0]?.p ?? "";
          it.st = it.vids!.length ? "已出素材" : it.d <= cutoff ? "未出素材" : "拍摄中";
          a.n++;
          if (it.vids!.length) a.vid++; else if (it.d <= cutoff) a.open++;
        }
      }
    }
    const skuMap = new Map<string, string>();
    if (skuIds.length) {
      const { data, error } = await admin().from("sku_product_map").select("sku_id,merchant_sku").in("sku_id", skuIds);
      if (error) errors.push(`SKU 映射：${error.message}`);
      for (const x of (data ?? []) as Array<{ sku_id: string; merchant_sku: string }>) if (x.merchant_sku) skuMap.set(x.sku_id, x.merchant_sku);
    }
    // 归因 BD：当前归属表 creator_ownership（与归因同口径，每晚「同步达人登记」重建），用户名优先、昵称兜底
    const own = new Map<string, { bd: string; why: string; last: string }>();
    const nicks = [...new Set(apps.map((a) => normalizeName(a.creator?.nickname ?? "")).filter(Boolean))];
    if (handles.length || nicks.length) {
      const { data, error } = await admin().from("creator_ownership")
        .select("key_type,match_key,owner_bd,country,owner_last_register_date,evidence").in("country", pool).in("match_key", [...handles, ...nicks]).limit(5000);
      if (error) errors.push(`归属表：${error.message}`);
      for (const x of (data ?? []) as Array<{ key_type: string; match_key: string; owner_bd: string; country: string; owner_last_register_date: string | null; evidence: { steps?: string[] } | null }>) {
        const k = `${x.key_type}:${x.match_key}`;
        const last = x.owner_last_register_date ?? "";
        const cur = own.get(k);
        if (cur && cur.last >= last) continue;
        const steps = (x.evidence?.steps ?? []).slice(-1); // 1219：只留最近一次互动（负责人 12-19：不要首次接触）
        own.set(k, { bd: x.owner_bd, why: [`${x.country} · ${x.key_type === "HANDLE" ? "用户名" : "昵称"}匹配`, ...steps].join("\n"), last });
      }
    }
    const perf = new Map<string, Perf>();
    const apiHist = new Map<string, SampleApp[]>();
    const merged = new Set<string>();
    for (const oid of lite ? [] : [...new Set(apps.map((a) => a.creator?.creator_open_id ?? "").filter(Boolean))]) {
      // 达人广场表现（销量、带货率、播放、TikTok 主页 URI）；统计窗口以接口口径为准，未核验
      const pr = await ttsCall<{ creator?: Perf }>({ ...T, method: "GET", path: `/affiliate_seller/202608/marketplace_creators/${oid}` });
      if (pr.code === 0 && pr.data?.creator) perf.set(oid, pr.data.creator);
      else errors.push(apiErr(`达人表现 ${oid}`, pr));
      await new Promise((r) => setTimeout(r, 120)); // 1215.629：MX 109 位达人连续请求触发 429（36009037），每次间隔 120ms
      // 1216.632：本店该达人全部申样单（只读，取最近 50 条），补飞书没登记的发样
      const hs = await ttsCall<{ sample_applications?: SampleApp[] }>({
        ...T, method: "POST", path: "/affiliate_seller/202508/sample_applications/search", query: { page_size: 50 }, body: { creator_user_oepn_id: oid },
      });
      if (hs.code === 0) apiHist.set(oid, (hs.data?.sample_applications ?? []).filter((x) => API_SAMPLE_ST[x.status ?? ""]));
      else errors.push(apiErr(`申样历史 ${oid}`, hs));
      await new Promise((r) => setTimeout(r, 120));
    }
    // 接口历史 SKU → 商家 SKU（与建联表 SKU 对得上）
    const moreSku = [...new Set([...apiHist.values()].flat().map((x) => x.product?.sku_id ?? "").filter((id) => id && !skuMap.has(id)))];
    if (moreSku.length) {
      const { data } = await admin().from("sku_product_map").select("sku_id,merchant_sku").in("sku_id", moreSku);
      for (const x of (data ?? []) as Array<{ sku_id: string; merchant_sku: string }>) if (x.merchant_sku) skuMap.set(x.sku_id, x.merchant_sku);
    }
    // 合并：接口申样单 vs 建联表。同 SKU（商家 SKU 互相包含）且建联表发样日在申请日 -3～+30 天内 → 同一次发样（两边）；
    // 否则算「接口」（BD 未登记）。飞书只有、接口没有的保持「飞书」（线下寄样 / 其他店铺）。
    const localDay = (ts?: number) => (ts ? new Date((ts + offsetOf(shop) * 3600) * 1000).toISOString().slice(0, 10) : "");
    const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86400_000).toISOString().slice(0, 10);
    for (const a of apps) {
      const oid = a.creator?.creator_open_id ?? "";
      const h = normHandle(a.creator?.username ?? "");
      const list = apiHist.get(oid);
      if (!list || !h || merged.has(h)) continue;
      merged.add(h);
      const e = hist.get(h) ?? { n: 0, vid: 0, open: 0, last: "", staff: new Set<string>(), items: [], act: "", actType: "", api: 0 };
      for (const x of list) {
        const day = localDay(x.create_time);
        const sku = skuMap.get(x.product?.sku_id ?? "") || x.product?.sku_name || "";
        const st = API_SAMPLE_ST[x.status ?? ""];
        const k = skuKey(sku);
        const hit = e.items
          .filter((it) => it.src === "飞书" && day && it.d >= addDays(day, -3) && it.d <= addDays(day, 30)
            && (!k || !skuKey(it.sku) || skuKey(it.sku).includes(k) || k.includes(skuKey(it.sku))))
          .sort((p, q) => Math.abs(Date.parse(p.d) - Date.parse(day)) - Math.abs(Date.parse(q.d) - Date.parse(day)))[0];
        if (hit) { hit.src = "两边"; hit.api = st; continue; }
        e.items.push({ d: day, sku, staff: "", vid: "", post: "", st, src: "接口" });
        if (x.status !== "APPROVED" && x.status !== "AWAITING_SHIPMENT") {
          e.api++;
        }
      }
      if (e.items.length) hist.set(h, e);
    }
    for (const a of apps) {
      done++;
      const c = a.creator ?? {};
      const pf = perf.get(c.creator_open_id ?? "");
      const h = hist.get(normHandle(c.username ?? ""));
      const gmv = c.gmv?.amount === undefined || c.gmv?.amount === "" ? null : Number(c.gmv.amount);
      const cur = (c.gmv?.currency || REGION_CURRENCY[region] || "").toUpperCase();
      const rate = cur === "USD" ? 1 : rates.get(cur);
      if (gmv !== null && !rate && cur) missingCur.add(cur);
      const ttUid = (pf?.profile_tt_uri ?? "").match(/profile\/(\d+)/)?.[1] ?? "";
      rows.push([
        a.id ?? "", a.status ?? "", c.username ?? "", c.nickname ?? "", ttUid, c.creator_open_id ?? "", c.avatar_url ?? "",
        num(c.follower_count), gmv, cur, gmv !== null && rate ? Math.round((gmv / rate) * 100) / 100 : null,
        num(pf?.units_sold), num(c.content_count),
        c.fulfillment_percentage === undefined || c.fulfillment_percentage === "" ? null : Number(c.fulfillment_percentage),
        num(pf?.post_rate), num(pf?.avg_ec_video_play_count), num(pf?.creator_profile?.video_publish_cnt_30d_med),
        h?.n ?? 0, h?.vid ?? 0, h?.open ?? 0, h?.last ?? "", h ? [...h.staff].join("/") : "",
        h ? JSON.stringify(h.items.sort((p, q) => (p.d < q.d ? 1 : -1)).map(({ key: _k, ...it }) => it)) : "[]",
        a.product?.id ?? "", a.product?.title ?? "", a.product?.sku_id ?? "", a.product?.sku_name ?? "", skuMap.get(a.product?.sku_id ?? "") ?? "",
        a.commission_rate === undefined ? "" : String(a.commission_rate), a.is_approvable === undefined ? "" : a.is_approvable ? "是" : "否",
        (a.disapprovable_reasons ?? []).join("/"), a.partner_name ?? "", fmtTime(a.approve_expiration_time, shop),
        ...(() => {
          const o = own.get(`HANDLE:${normHandle(c.username ?? "")}`) ?? own.get(`NICKNAME:${normalizeName(c.nickname ?? "")}`);
          return [o?.bd ?? "", o?.why ?? "", h?.act ?? "", h?.actType ?? ""];
        })(),
        site, num(a.approve_expiration_time), perfDetail(pf), h?.api ?? 0,
      ]);
    }
    pageToken = r.data?.next_page_token ?? "";
  } while (pageToken && Date.now() - started < SOFT_MS);
  return {
    kind: "samples", columns: SAMPLE_COLUMNS, rows,
    next_cursor: pageToken && !errors.some((e) => e.startsWith("sample_applications")) ? { page_token: pageToken, done } : null,
    progress: { done, total, unit: "条申样" },
    meta: { status, unfulfilled_after_days: UNFULFILLED_AFTER_DAYS, missing_currencies: [...missingCur], rate_currencies: [...rates.keys()] }, errors,
  };
}

// ═══ 5b. 申样审核服务器缓存（1218.679）═══════════════════════════════════════
// 负责人 2026-12-18：缓存 1 天，除非手动「重新读取」；每天新加坡 07:10–07:58 预拉（pg_cron sample-cache-prefetch → 路由
// sample-digest-cron mode=prefetch → 本函数 samples_cache_step），页面打开直接显示缓存。表与 RPC 见 20261218100000。
const sgtDate = (ms = Date.now()) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const CACHE_STEP_SHOPS = 3; // 每步并行店铺数（各店铺限速独立）

async function cacheAppend(shopId: string, run: string, reset: boolean, c: Chunk): Promise<boolean> {
  const { data, error } = await admin().rpc("sample_cache_append", {
    p_shop: shopId, p_run: run, p_reset: reset, p_columns: c.columns, p_rows: c.rows, p_errors: c.errors,
    p_missing: (c.meta as { missing_currencies?: string[] } | undefined)?.missing_currencies ?? [], p_cursor: c.next_cursor,
  });
  if (error) throw new Error(`写申样缓存失败：${error.message}`);
  return data === true;
}
const fatalSampleErr = (c: Chunk) => c.errors.find((e) => e.startsWith("sample_applications"));

/** 1218.685：读完一份待审后，库里仍是待审、但这次没读到的单（TikTok 后台审了 / 过期 / 达人撤回）按 ID 回查真实状态写回。
 *  失败只记日志：这些单仍是 PENDING，下一次读完再查。返回回查条数。 */
async function resolveStale(shop: Shop, run: string): Promise<number> {
  const { data, error } = await admin().rpc("sample_apps_stale", { p_shop: shop.shop_id, p_run: run });
  if (error) { console.error("sample_apps_stale", error.message); return 0; }
  const ids = ((data ?? []) as unknown[]).map((x) => String(typeof x === "object" && x ? Object.values(x as object)[0] : x)).filter(Boolean);
  const items: { id: string; status: string; t: number | null }[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const r = await ttsCall<{ sample_applications?: SampleApp[] }>({
      accessToken: shop.access_token, shopCipher: shop.shop_cipher, method: "POST", path: "/affiliate_seller/202508/sample_applications/search",
      query: { page_size: 50 }, body: { application_ids: part },
    });
    if (r.code !== 0) { console.error("sample stale search", apiErr("sample_applications/search", r)); break; }
    const got = new Map((r.data?.sample_applications ?? []).map((x) => [x.id ?? "", x]));
    for (const id of part) {
      const x = got.get(id);
      items.push({ id, status: x?.status || "NOT_FOUND", t: x?.update_time ?? null });
    }
    await new Promise((res) => setTimeout(res, 120));
  }
  if (!items.length) return 0;
  const { error: e2 } = await admin().rpc("sample_apps_set_status", { p_shop: shop.shop_id, p_items: items });
  if (e2) console.error("sample_apps_set_status", e2.message);
  return items.length;
}

// ── 寄样跟踪增量（1218.687）：Search Sample Applications 按 update_time 窗口读全部状态，写 sample_applications 寄样字段 ──
type TrackCursor = { from: number; to: number; page_token: string; n?: number };
const TRACK_BACK_DAYS = 60; // 首次回看天数
async function trackStep(shop: Shop, since: number | null, cur0: TrackCursor | null): Promise<string> {
  const started = Date.now();
  const nowS = Math.floor(started / 1000);
  const cur: TrackCursor = cur0 ?? { from: since ? since - 3600 : nowS - TRACK_BACK_DAYS * 86400, to: nowS, page_token: "", n: 0 };
  const T = { accessToken: shop.access_token, shopCipher: shop.shop_cipher };
  let err = "";
  do {
    const r = await ttsCall<{ sample_applications?: SampleApp[]; next_page_token?: string }>({
      ...T, method: "POST", path: "/affiliate_seller/202508/sample_applications/search",
      query: { page_size: 50, page_token: cur.page_token }, body: { update_time_ge: cur.from, update_time_lt: cur.to },
    });
    if (r.code !== 0) { err = apiErr("sample_applications/search(跟踪)", r); break; }
    const apps = r.data?.sample_applications ?? [];
    if (apps.length) {
      const items = apps.map((a) => ({
        id: a.id ?? "", status: a.status ?? "", t: a.update_time ?? null, ct: a.create_time ?? null,
        order_id: a.order_id ?? "", tracking_number: a.tracking_number ?? "", ship_dl: a.shipment_expiration_time ?? null,
        ful: a.fulfillment_status ?? "", oid: a.creator?.creator_open_id ?? "", handle: normHandle(a.creator?.username ?? ""),
        nick: a.creator?.nickname ?? "", pid: a.product?.id ?? "", title: a.product?.title ?? "", sku_id: a.product?.sku_id ?? "",
        sku_name: a.product?.sku_name ?? "", appr_dl: a.approve_expiration_time ?? null,
      }));
      const { error } = await admin().rpc("sample_apps_track", { p_shop: shop.shop_id, p_items: items });
      if (error) { err = `写寄样跟踪失败：${error.message}`; break; }
      cur.n = (cur.n ?? 0) + apps.length;
    }
    cur.page_token = r.data?.next_page_token ?? "";
    // 1219.699：12-19 PH 首跑连续 429（36009037 QPM），间隔 120ms → 700ms（≤约 85 次/分）
    await new Promise((res) => setTimeout(res, 700));
  } while (cur.page_token && Date.now() - started < SOFT_MS);
  const done = !err && !cur.page_token;
  const upd = err
    // 1219.699：失败也存已读到的页（原来不存 → 每次从第 1 页重读，PH 一直卡在同一处 429）
    ? { track_error: err.slice(0, 1000), track_cursor: cur.n ? cur : (cur0 ?? null), last_attempt_at: new Date().toISOString(), lock_until: null }
    : done
      ? { track_since: cur.to, track_cursor: null, track_at: new Date().toISOString(), track_error: null, lock_until: null }
      : { track_cursor: cur, track_error: null, lock_until: null };
  const { error } = await admin().from("sample_review_cache").update(upd).eq("shop_id", shop.shop_id);
  if (error) return `fail: ${error.message.slice(0, 120)}`;
  return err ? `fail: ${err.slice(0, 120)}` : `${cur.n ?? 0}${done ? " done" : ""}`;
}

// ── 寄样跟踪真实寄出 / 签收时间（负责人 12-22「都改成准确的数据显示」）──
// 申样单接口只有 update_time；样品订单在订单接口有 collection_time（揽收 = 寄出）、delivery_time（签收）。
// 先用库里 tts_orders（订单每日入库的店免调接口），剩下的 Get Order Detail 每次 ≤50 单，翻完记 sample_review_cache.order_at。
async function orderStep(shop: Shop, budgetMs: number): Promise<string> {
  const started = Date.now();
  const { data, error } = await admin().rpc("sample_order_fill", { p_shop: shop.shop_id, p_limit: 1000 });
  if (error) return /sample_order_fill|function/.test(error.message) ? "skip(无订单时间 SQL)" : `fail: ${error.message.slice(0, 120)}`;
  const ids = ((data ?? []) as unknown[]).map((x) => String(typeof x === "object" && x ? Object.values(x as object)[0] : x)).filter(Boolean);
  let n = 0, err = "", i = 0;
  for (; i < ids.length && Date.now() - started < budgetMs; i += 50) {
    const part = ids.slice(i, i + 50);
    const r = await ttsCall<{ orders?: { id?: string; collection_time?: number; delivery_time?: number }[] }>({
      accessToken: shop.access_token, shopCipher: shop.shop_cipher, method: "GET", path: "/order/202309/orders", query: { ids: part.join(",") },
    });
    if (r.code !== 0) { err = apiErr("orders(样品订单时间)", r); break; }
    const got = new Map((r.data?.orders ?? []).map((o) => [o.id ?? "", o]));
    const items = part.map((o) => ({ o, s: got.get(o)?.collection_time ?? null, d: got.get(o)?.delivery_time ?? null }));
    const { error: e2 } = await admin().rpc("sample_order_set", { p_shop: shop.shop_id, p_items: items });
    if (e2) { err = `写订单时间失败：${e2.message}`; break; }
    n += part.length;
    await new Promise((res) => setTimeout(res, 500));
  }
  // 补完或没有订单权限都记 order_at，今天不再排队（失败原因看返回）
  const finished = i >= ids.length || !!err;
  if (finished) await admin().from("sample_review_cache").update({ order_at: new Date().toISOString() }).eq("shop_id", shop.shop_id);
  return err ? `fail: ${err.slice(0, 120)}` : `订单 ${n}/${ids.length}${finished ? " done" : ""}`;
}

/** 定时一步：挑今天（新加坡日期）还没读完的店，最多 3 家并行各读一片 */
async function samplesCacheStep(): Promise<Record<string, unknown>> {
  const run = `cron:${sgtDate()}`;
  const todayStart = Date.parse(`${sgtDate()}T00:00:00+08:00`);
  const now = Date.now();
  const [{ data: shops, error: e1 }, { data: caches, error: e2 }, { data: tr, error: e3 }] = await Promise.all([
    admin().from("tts_shops").select("shop_id,shop_cipher,shop_name,region,access_token,app_code"),
    admin().from("sample_review_cache").select("shop_id,fetched_at,next_run,next_updated_at,lock_until,last_error,last_attempt_at"),
    // 寄样跟踪列（20261218140000）；没跑那份 SQL 时这一查报错 → 只跳过跟踪，不影响待审预拉
    admin().from("sample_review_cache").select("shop_id,track_at,track_error,track_since,track_cursor"),
  ]);
  // 1222 订单时间列（20261222140000）；没跑时只跳过订单时间
  const { data: oa, error: e4 } = await admin().from("sample_review_cache").select("shop_id,order_at");
  if (e1) throw e1;
  if (e2) throw new Error(`读申样缓存失败：${e2.message}`);
  type C = { shop_id: string; fetched_at: string | null; next_run: string | null; next_updated_at: string | null; lock_until: string | null; last_error: string | null; last_attempt_at: string | null;
    track_at?: string | null; track_error?: string | null; track_since?: number | null; track_cursor?: TrackCursor | null; order_at?: string | null };
  const byShop = new Map(((caches ?? []) as C[]).map((c) => [c.shop_id, c]));
  for (const x of (e3 ? [] : tr ?? []) as C[]) { const c = byShop.get(x.shop_id); if (c) Object.assign(c, x); }
  for (const x of (e4 ? [] : oa ?? []) as C[]) { const c = byShop.get(x.shop_id); if (c) Object.assign(c, x); }
  const t = (s: string | null) => (s ? Date.parse(s) : 0);
  const todo = ((shops ?? []) as Shop[]).filter((s) => {
    const c = byShop.get(s.shop_id);
    if (!c) return true;
    if (t(c.fetched_at) >= todayStart) return false; // 今天已读完（定时或手动）
    if (t(c.lock_until) > now) return false; // 另一步正在读
    if (c.next_run?.startsWith("manual:") && t(c.next_updated_at) > now - 10 * 60_000) return false; // 页面正在读
    if (c.last_error && t(c.last_attempt_at) > now - 8 * 60_000) return false; // 刚失败，8 分钟后再试
    return true;
  });
  // 1218.687 寄样跟踪：待审读完后，同一窗口按「最近更新时间」增量刷新全部状态（每店每天一次；新列未建时跳过）
  const trackReady = !e3;
  const todoTrack = trackReady ? ((shops ?? []) as Shop[]).filter((s) => {
    const c = byShop.get(s.shop_id);
    if (!c || t(c.fetched_at) < todayStart) return false; // 先读待审
    if (t(c.track_at ?? null) >= todayStart && (e4 || t(c.order_at ?? null) >= todayStart)) return false;
    if (t(c.lock_until) > now) return false;
    if (c.track_error && t(c.last_attempt_at) > now - 8 * 60_000) return false;
    return true;
  }) : [];
  const results: Record<string, string> = {};
  const trackSlots = Math.max(0, CACHE_STEP_SHOPS - todo.length);
  const tracks = todoTrack.slice(0, trackSlots).map(async (shop) => {
    const site = siteOfShop(shop) || shop.shop_id;
    const { data: claim } = await admin().rpc("sample_cache_claim", { p_shop: shop.shop_id });
    if (!(claim ?? []).length) { results[`${site}·跟踪`] = "locked"; return; }
    const c = byShop.get(shop.shop_id)!;
    const t0 = Date.now();
    const tracked = t(c.track_at ?? null) >= todayStart;
    const r1 = tracked ? "done" : await trackStep(shop, c.track_since ?? null, c.track_cursor ?? null);
    if (!tracked) results[`${site}·跟踪`] = r1;
    // 状态读完再补订单时间（同一步剩余时间；不够就下一步接着补）
    if (!e4 && / ?done$/.test(r1) && Date.now() - t0 < SOFT_MS - 5_000) {
      results[`${site}·订单`] = await orderStep(shop, SOFT_MS - (Date.now() - t0));
      await admin().from("sample_review_cache").update({ lock_until: null }).eq("shop_id", shop.shop_id);
    }
  });
  await Promise.all([...tracks, ...todo.slice(0, CACHE_STEP_SHOPS).map(async (shop) => {
    const site = siteOfShop(shop) || shop.shop_id;
    try {
      const { data: claim, error } = await admin().rpc("sample_cache_claim", { p_shop: shop.shop_id });
      if (error) throw new Error(`认领失败：${error.message}`);
      const row = (claim ?? [])[0] as { next_run: string | null; next_cursor: Record<string, unknown> | null } | undefined;
      if (!row) { results[site] = "locked"; return; }
      const cont = row.next_run === run && row.next_cursor;
      const chunk = await exportSamples(shop, { status: "PENDING", cursor: cont ? row.next_cursor : undefined }, Date.now());
      const fatal = fatalSampleErr(chunk);
      if (fatal) { await admin().rpc("sample_cache_fail", { p_shop: shop.shop_id, p_error: fatal }); results[site] = `fail: ${fatal.slice(0, 120)}`; return; }
      const ok = await cacheAppend(shop.shop_id, run, !cont, chunk);
      const stale = ok && !chunk.next_cursor ? await resolveStale(shop, run) : 0;
      results[site] = `${chunk.progress.done}/${chunk.progress.total ?? "?"}${chunk.next_cursor ? "" : " done"}${stale ? ` stale ${stale}` : ""}`;
    } catch (e) {
      const msg = (e as Error).message;
      await admin().rpc("sample_cache_fail", { p_shop: shop.shop_id, p_error: msg });
      results[site] = `fail: ${msg.slice(0, 120)}`;
    }
  })]);
  return { run, pending: todo.length, tracking: todoTrack.length, stepped: results };
}

// ═══ 6. 每日增量入库（kind=sync）═══════════════════════════════════════════
// 存接口原文（去空值/0），口径映射放在汇总计算层。首次从 SYNC_FROM 回填，分片续跑；之后每轮只拉增量。
const SYNC_FROM = "2026-08-01"; // 负责人 2026-11-25：对账用过去三个月
const ORDER_OVERLAP_S = 2 * 3600; // 订单增量窗口往回重叠 2 小时，防止分页期间被更新的订单漏掉
const STMT_OVERLAP_S = 2 * 86400; // 结算单往回重叠 2 天

/** 去掉 null / "" / 0 / "0.00" / 空对象，保留数组与布尔；字符串去掉 \u0000（Postgres jsonb 不接受，
 *  2026-11-25 PH 订单因此整页写入失败「unsupported Unicode escape sequence」） */
function prune(v: unknown): unknown {
  if (typeof v === "string") return v.replace(/\u0000/g, "");
  if (Array.isArray(v)) return v.map(prune);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const p = prune(x);
      if (p === null || p === undefined || p === "" || p === 0) continue;
      if (typeof p === "string" && /^-?0+(\.0+)?$/.test(p)) continue;
      if (typeof p === "object" && !Array.isArray(p) && !Object.keys(p as object).length) continue;
      o[k] = p;
    }
    return o;
  }
  return v;
}
/** 买家个人信息不入库（与订单导出口径一致：买家用户名/收件人/电话/详细地址不导出）。
 *  只保留收件地址的 postal_code（接口已打码）、region_code、district_info（省市区，用于 Country/Province/District 列）。 */
const ADDR_KEEP = new Set(["postal_code", "region_code", "district_info"]);
// 昵称 / 头像 US 订单会返回；cpf 为巴西税号（接口文档有，现有店铺未见）
const BUYER_PII = new Set(["buyer_email", "user_id", "buyer_nickname", "buyer_avatar", "cpf", "cpf_name"]);
function stripBuyerPii(o: Order): Order {
  const rest = Object.fromEntries(Object.entries(o).filter(([k]) => !BUYER_PII.has(k)));
  const addr = o.recipient_address as Record<string, unknown> | undefined;
  return {
    ...rest,
    recipient_address: addr ? Object.fromEntries(Object.entries(addr).filter(([k]) => ADDR_KEEP.has(k))) : undefined,
  } as Order;
}

/** 入库瘦身：黑名单（负责人 2026-11-26：撤回当天的白名单方案，仍按「去掉明确不需要的字段」，再筛一遍尽量多去）。
 *  接口新出现的字段默认照存（并提示），不会因为没登记而丢。
 *  ① 直接去掉：顶层 8 个时限字段（TOP_DROP，导出与汇总都不用）、delivery_option_id / shipping_provider_id（名称照存）；
 *     商品行图片、商品标题、行上重复的物流单号/物流商（原有）；省市区 iso_code / address_level_name（原有）。
 *  ② 等于订单级 / 默认值才去掉（无损；读原文时字段缺省 = 取订单级值或默认值）：
 *     商品行 currency = payment.currency、rts_time = 订单 rts_time、package_id = packages[0].id、display_status = 订单 status、
 *     cancel_user = 订单 cancellation_initiator、cancel_reason = 订单 cancel_reason、sku_type = "NORMAL"；
 *     顶层 delivery_type = "HOME_DELIVERY"、shipping_type = "TIKTOK"、order_type = "NORMAL"；顶层与商品行所有布尔值 false（缺省即 false）。
 *  依据：2026-11-26 库内抽 2%（3,899 个商品行）——上述行级字段与订单级 100% 相同（cancel_reason 467/473，不同的照存），
 *  delivery_type / shipping_type 全部为上述默认值，没有多包裹订单。
 *  存量回刷 SQL（20261126160000_tts_orders_slim.sql）与这里规则必须一致。 */
const TOP_DROP = new Set(["tts_sla_time", "cancel_order_sla_time", "rts_sla_time", "shipping_due_time", "collection_due_time",
  "fast_rts_sla_time", "fast_dispatch_sla_time", "fast_collection_sla_time", "delivery_option_id", "shipping_provider_id"]);
const TOP_DEFAULT: Record<string, unknown> = { delivery_type: "HOME_DELIVERY", shipping_type: "TIKTOK", order_type: "NORMAL" };
const LINE_ITEM_DROP = new Set(["sku_image", "product_name", "tracking_number", "shipping_provider_name", "shipping_provider_id"]);
const DISTRICT_DROP = new Set(["iso_code", "address_level_name"]);
function slimOrder(o: Order): Order {
  const src = o as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (TOP_DROP.has(k) || v === false || (k in TOP_DEFAULT && v === TOP_DEFAULT[k])) continue;
    out[k] = v;
  }
  const pkg0 = (o.packages?.[0] as { id?: unknown } | undefined)?.id;
  const same: Record<string, unknown> = {
    currency: o.payment?.currency, rts_time: src.rts_time, package_id: pkg0, display_status: src.status,
    cancel_user: src.cancellation_initiator, cancel_reason: src.cancel_reason, sku_type: "NORMAL",
  };
  if (o.line_items) {
    out.line_items = o.line_items.map((li) => Object.fromEntries(Object.entries(li as Record<string, unknown>).filter(([k, v]) =>
      !LINE_ITEM_DROP.has(k) && v !== false && !(k in same && v !== undefined && v === same[k]))));
  }
  const addr = o.recipient_address as { district_info?: Array<Record<string, unknown>> } | undefined;
  if (addr) {
    out.recipient_address = { ...addr, district_info: addr.district_info?.map((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !DISTRICT_DROP.has(k)))) };
  }
  return out as unknown as Order;
}

// —— 瘦身校验（负责人 2026-11-26：要有接口变化、数据不一致提示）——
// 已见过的字段（2026-11-26 库内实见 + 瘦身去掉的）。不在其中的非空字段 = 接口新字段 → 照存并提示。收件地址跳过（个人信息，入库前已裁掉）。
const TOP_SEEN = new Set(["id", "status", "create_time", "update_time", "paid_time", "rts_time", "collection_time", "delivery_time", "cancel_time",
  "cancellation_initiator", "cancel_reason", "fulfillment_type", "tracking_number", "delivery_option_name", "shipping_provider", "buyer_message",
  "payment_method_name", "seller_note", "warehouse_id", "is_sample_order", "is_replacement_order", "payment", "line_items", "packages",
  "recipient_address", "buyer_email", "user_id", "delivery_type", "commerce_platform", "order_type", "shipping_type", "authentication_required",
  "request_cancel_time", "split_or_combine_tag", "delivery_sla_time", "is_exchange_order", "is_subscription_order", "auto_combine_group_id",
  "fast_delivery_program", "has_updated_recipient_address", "is_on_hold_order", "is_cod", "is_refundable_sample", "is_buyer_request_cancel", ...BUYER_PII, ...TOP_DROP]);
const LI_SEEN = new Set(["id", "sku_id", "product_id", "seller_sku", "sku_name", "sku_type", "original_price", "sale_price", "seller_discount",
  "platform_discount", "is_gift", "package_id", "rts_time", "display_status", "package_status", "currency", "cancel_reason", "cancel_user",
  "gift_retail_price", "room_id", "buyer_service_fee", "retail_delivery_fee", "shipping_vat_amount", "shipping_vat_rate",
  "is_dangerous_good", "is_pod_customized", "item_tax", ...LINE_ITEM_DROP]);
// 每单必须有的字段：缺了说明接口结构变了（字段改名/挪位置）
const REQUIRED_TOP = ["id", "status", "create_time", "update_time", "payment"];
const REQUIRED_LI = ["sku_id", "sale_price", "original_price"];
const present = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length);
// 对比导出行时跳过「Product Name」：商品标题 2026-11-25 起就不入库（负责人定），不算不一致
const PRODUCT_NAME_COL = ORDER_COLUMNS.indexOf("Product Name");
const PRODUCT_NAME_COL_TH = ORDER_COLUMNS_TH.indexOf("Product Name");
/** 返回本单「瘦身后导出结果不变」；不一致时调用方改存完整原文（去个人信息），不丢数 */
function checkSlim(o: Order, slim: Order, shop: Shop, found: Map<string, string>): boolean {
  const src = o as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(src)) if (present(v) && !TOP_SEEN.has(k)) found.set(`orders.新字段.${k}`, `${o.id}=${JSON.stringify(v).slice(0, 80)}`);
  for (const k of REQUIRED_TOP) if (!present(src[k])) found.set(`orders.缺字段.${k}`, o.id);
  if (!(o.line_items ?? []).length) found.set("orders.缺字段.line_items", o.id);
  for (const li of (o.line_items ?? []) as Array<Record<string, unknown>>) {
    for (const [k, v] of Object.entries(li)) if (present(v) && !LI_SEEN.has(k)) found.set(`orders.新字段.line_items.${k}`, `${o.id}=${JSON.stringify(v).slice(0, 80)}`);
    for (const k of REQUIRED_LI) if (!present(li[k])) found.set(`orders.缺字段.line_items.${k}`, o.id);
  }
  for (const p of (o.packages ?? []) as Array<Record<string, unknown>>) {
    for (const [k, v] of Object.entries(p)) if (k !== "id" && present(v)) found.set(`orders.新字段.packages.${k}`, `${o.id}=${JSON.stringify(v).slice(0, 80)}`);
  }
  const th = (shop.region ?? "").toUpperCase() === "TH";
  const skip = th ? PRODUCT_NAME_COL_TH : PRODUCT_NAME_COL;
  const rows = (x: Order) => JSON.stringify(orderRows(x, shop, th).map((r) => r.filter((_, i) => i !== skip)));
  if (rows(o) === rows(slim)) return true;
  found.set("orders.瘦身不一致", `${o.id}：瘦身前后导出行不同，该单已改存完整原文（之后同类单照此处理，只首次提示）`);
  return false;
}
const nonZero = (v: unknown) => (typeof v === "number" || typeof v === "string") && v !== "" && Number(v) !== 0 && isFinite(Number(v));

// —— 未登记字段检测（不静默：负责人 2026-11-25 要求接口/表头列项变化必须提示）——
const KNOWN_FIN = new Set(API_KEYS);
const FIN_TOP_KNOWN = new Set(["settlement_amount", "revenue_amount", "shipping_cost_amount", "fee_tax_amount", "adjustment_amount", "net_sales_amount", "reserve_amount"]);
function unknownFinFields(t: Tx, out: Map<string, string>) {
  for (const [g, get] of API_GROUPS) {
    const src = get(t);
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (typeof v === "object") continue;
      if (nonZero(v) && !KNOWN_FIN.has(`${g}.${k}`)) out.set(`finance.${g}.${k}`, `${t.id ?? ""}=${v}`);
    }
  }
  for (const [k, v] of Object.entries(t)) {
    if (/_amount$|_fee$/.test(k) && nonZero(v) && !FIN_TOP_KNOWN.has(k)) out.set(`finance.top.${k}`, `${t.id ?? ""}=${v}`);
  }
}
const PAY_KNOWN = new Set(["currency", "sub_total", "shipping_fee", "seller_discount", "platform_discount", "total_amount", "original_total_product_price",
  "original_shipping_fee", "shipping_fee_seller_discount", "shipping_fee_platform_discount", "shipping_fee_cofunded_discount", "tax",
  "payment_platform_discount", "product_tax", "shipping_fee_tax"]);
const LI_MONEY = /price|discount|fee|amount|tax/;
const LI_KNOWN = new Set(["original_price", "sale_price", "seller_discount", "platform_discount", "currency"]);
function unknownOrderFields(o: Order, out: Map<string, string>) {
  for (const [k, v] of Object.entries(o.payment ?? {})) if (nonZero(v) && !PAY_KNOWN.has(k)) out.set(`orders.payment.${k}`, `${o.id}=${v}`);
  for (const li of o.line_items ?? []) {
    for (const [k, v] of Object.entries(li as Record<string, unknown>)) {
      if (LI_MONEY.test(k) && nonZero(v) && !LI_KNOWN.has(k)) out.set(`orders.line_item.${k}`, `${o.id}=${v}`);
    }
  }
}

type SyncState = { watermark: string | null; cursor: Record<string, unknown> | null; unknown_fields: Record<string, unknown> };
async function loadState(shopId: string, kind: string): Promise<SyncState> {
  const { data, error } = await admin().from("tts_sync_state").select("watermark,cursor,unknown_fields").eq("shop_id", shopId).eq("kind", kind).maybeSingle();
  if (error) throw error;
  return (data as SyncState) ?? { watermark: null, cursor: null, unknown_fields: {} };
}
async function saveState(shopId: string, kind: string, st: SyncState, extra: Record<string, unknown>) {
  const { error } = await admin().from("tts_sync_state").upsert({
    shop_id: shopId, kind, watermark: st.watermark, cursor: st.cursor, unknown_fields: st.unknown_fields, last_run_at: new Date().toISOString(), ...extra,
  }, { onConflict: "shop_id,kind" });
  if (error) throw error;
}
/** 合并新发现的未登记字段，返回本次首次出现的 */
function mergeUnknown(st: SyncState, found: Map<string, string>): string[] {
  const fresh: string[] = [];
  for (const [path, sample] of found) {
    if (st.unknown_fields[path]) continue;
    st.unknown_fields[path] = { first_seen: new Date().toISOString(), sample };
    fresh.push(`${path}（例 ${sample}）`);
  }
  return fresh;
}
const iso = (s: number | undefined) => (s ? new Date(s * 1000).toISOString() : null);
/** SYNC_FROM（店铺本地 0 点）→ 秒 */
function syncFromSec(shop: Shop): number {
  const [y, m, d] = SYNC_FROM.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 1000 - offsetOf(shop) * 3600;
}

type OrdCur = { ge: number; lt: number; page_token: string; done: number };
/** month：补历史月份（按订单创建月拉，只拉一遍），进度单独存 kind = orders@YYYY-MM，不影响每日增量的水位 */
async function syncOrders(shop: Shop, started: number, month = "") {
  const stKind = month ? `orders@${month}` : "orders";
  const st = await loadState(shop.shop_id, stKind);
  if (month && st.watermark) return { part: "orders", month, finished: true, done: 0, errors: [] as string[], new_unknown: [] as string[] };
  const errors: string[] = [];
  const found = new Map<string, string>();
  let cur = st.cursor as OrdCur | null;
  if (!cur && month) {
    // 前后各多拉 3 小时：US / MX 夏令时与固定时差不一致，归月由库内按时区算
    const w = monthWindow(shop, month);
    cur = { ge: w.from - 3 * 3600, lt: w.to + 3 * 3600, page_token: "", done: 0 };
  }
  if (!cur) {
    const wm = st.watermark ? Date.parse(st.watermark) / 1000 - ORDER_OVERLAP_S : syncFromSec(shop);
    cur = { ge: Math.floor(wm), lt: Math.floor(Date.now() / 1000) - 60, page_token: "", done: 0 };
  }
  // 仓库 ID → 名称（订单原文只有 warehouse_id；汇总计算的履约率/头程/海外仓件数要用名称）。每轮刷新一次，存 tts_sync_state kind=warehouses
  if (!month) {
    const wh = await warehouseNames(shop, errors);
    if (wh.size) {
      const { error } = await admin().from("tts_sync_state").upsert({
        shop_id: shop.shop_id, kind: "warehouses", cursor: Object.fromEntries(wh), last_run_at: new Date().toISOString(), last_ok_at: new Date().toISOString(),
      }, { onConflict: "shop_id,kind" });
      if (error) errors.push(`仓库名写入失败：${error.message}`);
    }
    if (errors.length) {
      await saveState(shop.shop_id, stKind, st, { last_error: errors.join("；").slice(0, 2000) });
      return { part: "orders", finished: false, done: cur.done, window: [iso(cur.ge), iso(cur.lt)], errors, new_unknown: [] as string[] };
    }
  }
  let finished = false;
  do {
    const r = await ttsCall<{ orders?: Order[]; next_page_token?: string }>({
      method: "POST", path: "/order/202309/orders/search", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 100, sort_field: month ? "create_time" : "update_time", sort_order: "ASC", page_token: cur.page_token },
      body: month ? { create_time_ge: cur.ge, create_time_lt: cur.lt } : { update_time_ge: cur.ge, update_time_lt: cur.lt },
    });
    if (r.code !== 0) { errors.push(apiErr("orders/search", r)); break; }
    const orders = r.data?.orders ?? [];
    const returns = await returnsAllFor(shop, orders.map((o) => o.id), errors);
    if (errors.some((e) => e.startsWith("returns/search"))) break; // 退货信息缺了不入库，下轮重试本页
    const rows = orders.map((o) => {
      unknownOrderFields(o, found);
      const ret = returns.get(o.id);
      const clean = stripBuyerPii(o);
      const slim = slimOrder(clean);
      return {
        shop_id: shop.shop_id, order_id: o.id, status: o.status ?? null,
        create_time: iso(o.create_time), update_time: iso((o as { update_time?: number }).update_time),
        raw: prune(checkSlim(o, slim, shop, found) ? slim : clean), returns: ret?.length ? ret : null,
        synced_at: new Date().toISOString(),
      };
    });
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await admin().from("tts_orders").upsert(rows.slice(i, i + 200), { onConflict: "shop_id,order_id" });
      if (error) { errors.push(`tts_orders 写入失败：${error.message}`); break; }
    }
    if (errors.length) break;
    cur.done += orders.length;
    cur.page_token = r.data?.next_page_token ?? "";
    if (!cur.page_token) finished = true;
  } while (!finished && Date.now() - started < SOFT_MS);
  const fresh = mergeUnknown(st, found);
  if (finished) { st.watermark = new Date(cur.lt * 1000).toISOString(); st.cursor = null; } else st.cursor = cur;
  await saveState(shop.shop_id, stKind, st, errors.length ? { last_error: errors.join("；").slice(0, 2000) } : { last_error: null, ...(finished ? { last_ok_at: new Date().toISOString() } : {}) });
  return { part: "orders", finished: finished && !errors.length, done: cur.done, window: [iso(cur.ge), iso(cur.lt)], errors, new_unknown: fresh };
}

type FinSyncCur = { lt: number; pending: Array<{ id: string; time: number; currency: string }>; idx: number; page_token: string; tx: number };
/** 历史月份的订单要用到之后几个月的结算单：下单月起共 4 个月；2026-08 起的结算单每日入库已有，不重复拉 */
const HIST_STMT_MONTHS = 4;
/** month：补历史月份，进度单独存 kind = finance@YYYY-MM */
async function syncFinance(shop: Shop, started: number, month = "") {
  const stKind = month ? `finance@${month}` : "finance";
  const st = await loadState(shop.shop_id, stKind);
  if (month && st.watermark) return { part: "finance", month, finished: true, done: 0, tx: 0, errors: [] as string[], new_unknown: [] as string[] };
  const errors: string[] = [];
  const found = new Map<string, string>();
  let cur = st.cursor as FinSyncCur | null;
  if (!cur) {
    // 结算日期 = statement_time + 1 天（UTC），回填起点按结算日期 SYNC_FROM 往前 1 天
    const hist = month ? statementMonthWindow(month) : null;
    const ge = hist ? hist.from : st.watermark ? Math.floor(Date.parse(st.watermark) / 1000) - STMT_OVERLAP_S : statementMonthWindow(SYNC_FROM.slice(0, 7)).from;
    const lt = hist
      ? Math.min(statementMonthWindow(addMonths(month, HIST_STMT_MONTHS)).from, statementMonthWindow(SYNC_FROM.slice(0, 7)).from)
      : Math.floor(Date.now() / 1000);
    const list: Stmt[] = [];
    let tok = "";
    do {
      const r = await ttsCall<{ statements?: Stmt[]; next_page_token?: string }>({
        method: "GET", path: "/finance/202309/statements", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
        query: { statement_time_ge: ge, statement_time_lt: lt, page_size: 100, sort_field: "statement_time", sort_order: "ASC", page_token: tok },
      });
      if (r.code !== 0) { errors.push(apiErr("statements", r)); break; }
      list.push(...(r.data?.statements ?? []));
      tok = r.data?.next_page_token ?? "";
    } while (tok);
    if (errors.length) {
      await saveState(shop.shop_id, stKind, st, { last_error: errors.join("；").slice(0, 2000) });
      return { part: "finance", finished: false, done: 0, errors, new_unknown: [] as string[] };
    }
    if (list.length) {
      const { error } = await admin().from("tts_finance_statements").upsert(list.map((s) => ({
        shop_id: shop.shop_id, statement_id: s.id, statement_time: iso(s.statement_time ?? s.create_time), currency: s.currency ?? null, raw: prune(s),
      })), { onConflict: "shop_id,statement_id", ignoreDuplicates: false });
      if (error) throw new Error(`tts_finance_statements 写入失败：${error.message}`);
    }
    // 只拉交易明细还没入库的结算单（结算单生成后内容不变）
    const ids = list.map((s) => s.id);
    const synced = new Set<string>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await admin().from("tts_finance_statements").select("statement_id")
        .eq("shop_id", shop.shop_id).in("statement_id", ids.slice(i, i + 200)).not("tx_synced_at", "is", null);
      if (error) throw error;
      for (const d of data ?? []) synced.add((d as { statement_id: string }).statement_id);
    }
    cur = { lt, idx: 0, page_token: "", tx: 0, pending: list.filter((s) => !synced.has(s.id)).map((s) => ({ id: s.id, time: Number(s.statement_time ?? s.create_time ?? 0), currency: s.currency ?? "" })) };
  }
  while (cur.idx < cur.pending.length && Date.now() - started < SOFT_MS && !errors.length) {
    const sm = cur.pending[cur.idx];
    const r = await ttsCall<{ transactions?: Tx[]; next_page_token?: string }>({
      method: "GET", path: `/finance/202501/statements/${sm.id}/statement_transactions`, accessToken: shop.access_token, shopCipher: shop.shop_cipher,
      query: { page_size: 100, sort_field: "order_create_time", sort_order: "ASC", page_token: cur.page_token },
    });
    if (r.code !== 0) { errors.push(apiErr(`statement_transactions ${sm.id}`, r)); break; }
    const txs = r.data?.transactions ?? [];
    const rows = txs.map((t) => {
      unknownFinFields(t, found);
      const isOrder = (t.type ?? "ORDER") === "ORDER";
      return {
        shop_id: shop.shop_id, tx_id: String(t.id ?? `${sm.id}:${t.order_id ?? ""}:${t.adjustment_id ?? ""}`), statement_id: sm.id,
        statement_time: iso(sm.time), tx_type: t.type ?? null,
        order_id: isOrder ? (t.order_id ?? null) : (t.adjustment_order_id ?? t.associated_order_id ?? t.order_id ?? null),
        order_create_time: iso(Number((t as { order_create_time?: number }).order_create_time ?? 0) || undefined),
        raw: prune(t), synced_at: new Date().toISOString(),
      };
    });
    if (rows.length) {
      const { error } = await admin().from("tts_finance_tx").upsert(rows, { onConflict: "shop_id,tx_id" });
      if (error) { errors.push(`tts_finance_tx 写入失败：${error.message}`); break; }
    }
    cur.tx += rows.length;
    cur.page_token = r.data?.next_page_token ?? "";
    if (!cur.page_token) {
      const { count } = await admin().from("tts_finance_tx").select("tx_id", { count: "exact", head: true }).eq("shop_id", shop.shop_id).eq("statement_id", sm.id);
      const { error } = await admin().from("tts_finance_statements").update({ tx_synced_at: new Date().toISOString(), tx_count: count ?? null })
        .eq("shop_id", shop.shop_id).eq("statement_id", sm.id);
      if (error) { errors.push(`结算单 ${sm.id} 标记失败：${error.message}`); break; }
      cur.idx++;
    }
  }
  const fresh = mergeUnknown(st, found);
  const finished = cur.idx >= cur.pending.length && !errors.length;
  if (finished) { st.watermark = new Date(cur.lt * 1000).toISOString(); st.cursor = null; } else st.cursor = cur;
  await saveState(shop.shop_id, stKind, st, errors.length ? { last_error: errors.join("；").slice(0, 2000) } : { last_error: null, ...(finished ? { last_ok_at: new Date().toISOString() } : {}) });
  return { part: "finance", finished, done: cur.idx, total: cur.pending.length, tx: cur.tx, errors, new_unknown: fresh };
}

const siteOfShop = (s: Shop) => {
  const app = (s.app_code ?? "").trim();
  return app && app !== "sea" ? app.toUpperCase() : String(s.region ?? "").toUpperCase();
};
const normalizeName = (s: string) => String(s ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const normHandle = (h: string) => String(h ?? "").trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const started = Date.now();
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const kind = String(b.kind ?? "");
    // 定时身份只放行：每日入库 sync、只读 lite 申样（每日快过期推荐批准飞书，1216.634）
    // 1218.679：申样缓存预拉（samples_cache_step，只读 TikTok + 写缓存表）
    const cronOk = kind === "sync" || kind === "samples_cache_step" || (kind === "samples" && b.lite === true && (b.status ?? "PENDING") === "PENDING");
    // 1221.712（负责人 12-21）：按页面权限放行——申样 / 寄样跟踪（达人建联页）要「达人建联」，导出与折扣活动要「店铺数据导出」；
    // 全量入库 sync 与缓存预拉 samples_cache_step 仍只给管理员 / 定时任务
    const OUTREACH_KINDS = ["samples", "samples_cache_get", "samples_creator_gmv", "samples_track_list"];
    const EXPORT_KINDS = ["orders", "finance", "products", "affiliate", "activity_get", "activity_set"];
    if (!(cronOk && (await cronAuthed(req)))) {
      if (OUTREACH_KINDS.includes(kind)) await verifyPasscode(req, "outreach");
      else if (EXPORT_KINDS.includes(kind)) await verifyPasscode(req, "tts-export");
      else await requireAdmin(req);
    }
    // 店铺数据导出页的折扣活动 ID（按店铺），存库而非浏览器，换域名/换电脑都带得过去
    if (kind === "activity_get" || kind === "activity_set") {
      const key = { shop_id: "_global", kind: "export_activity_ids" };
      if (kind === "activity_set") {
        const ids = Object.fromEntries(Object.entries((b.ids ?? {}) as Record<string, unknown>)
          .map(([k, v]) => [String(k), String(v ?? "").trim()]).filter(([k, v]) => /^\d+$/.test(k) && /^\d*$/.test(v)));
        const { error } = await admin().from("tts_sync_state").upsert({ ...key, cursor: ids, last_run_at: new Date().toISOString() }, { onConflict: "shop_id,kind" });
        if (error) throw new Error(`保存折扣活动 ID 失败：${error.message}`);
        return json({ ids });
      }
      const { data, error } = await admin().from("tts_sync_state").select("cursor").eq("shop_id", key.shop_id).eq("kind", key.kind).maybeSingle();
      if (error) throw new Error(`读取折扣活动 ID 失败：${error.message}`);
      return json({ ids: (data?.cursor ?? {}) as Record<string, string> });
    }
    if (kind === "samples_cache_step") return json(await samplesCacheStep());
    // 页面打开：since = 本浏览器缓存的读取时间，服务器没有更新的就不回传数据
    if (kind === "samples_cache_get") {
      const sid = String(b.shop_id ?? "");
      const recent = new Date(Date.now() - 3 * 86400_000).toISOString();
      // 1218.685：申样单在 sample_applications（一单一行）；显示 = 待审 + 3 天内离开待审的（已通过 / 已拒绝 / 过期 / 撤回）
      // 1218.690：带备注列（note / note_by / note_at）；备注 SQL 未执行时退回不带备注的读法，页面照常
      // 1222.726：翻页读全（原 .limit(5000) 实际只回 1000 行，PH 待审 687 条有 556 条不显示）；
      // 没有显示行的单（寄样跟踪写的、只有状态）页面用不到，直接不读
      type A = { application_id: string; status: string; status_time: string | null; row: Cell[] | null; review_result: string | null; reviewed_by: string | null; reviewed_at: string | null; review_via: string | null;
        note?: string | null; note_by?: string | null; note_at?: string | null };
      const appsQ = (cols: string) => readPaged<A>((from, to) => admin().from("sample_applications").select(cols).eq("shop_id", sid).not("row", "is", null)
        .or(`status.eq.PENDING,reviewed_at.gte.${recent},status_time.gte.${recent}`)
        .order("approve_deadline", { ascending: true, nullsFirst: false }).order("application_id").range(from, to));
      const BASE = "application_id,status,status_time,row,review_result,reviewed_by,reviewed_at,review_via";
      const [{ data, error }, apps] = await Promise.all([
        admin().from("sample_review_cache").select("columns,errors,missing_currencies,fetched_at,source,last_error,last_attempt_at").eq("shop_id", sid).maybeSingle(),
        appsQ(`${BASE},note,note_by,note_at`)
          .catch((e: { message: string }) => { if (/note/.test(e.message)) return appsQ(BASE); throw e; })
          .catch((e: { message: string }) => { throw new Error(`读申样单失败：${e.message}`); }),
      ]);
      if (error) throw new Error(`读申样缓存失败：${error.message}`);
      const list: A[] = apps;
      // 备注 [原文, 修改人, 时间]：改过的都回传（含已清空 = 空串），页面按申样单 ID 合并
      const notes = Object.fromEntries(list.filter((a) => a.note_at).map((a) => [a.application_id, [a.note ?? "", a.note_by ?? "", a.note_at ?? ""]]));
      const OTHER: Record<string, string> = { OVERDUE_CANCELLED: "EXPIRED", WITHDRAW_CANCELLED: "WITHDRAWN" };
      // [结果, 操作人, 时间]：结果 APPROVED / REJECTED / EXPIRED / WITHDRAWN / CANCELLED；TikTok 后台审的操作人 = 「TikTok后台」（接口不给审核人）
      // 只回传本页显示的单（1218.687 起寄样跟踪也往这张表写只有状态、没有显示行的单）
      const reviews = Object.fromEntries(list.filter((a) => a.status !== "PENDING" && Array.isArray(a.row)).map((a) => [a.application_id, [
        a.review_result ?? OTHER[a.status] ?? "CANCELLED",
        a.reviewed_by || a.review_via || "TikTok后台",
        a.reviewed_at ?? a.status_time ?? "",
      ]]));
      if (!data?.fetched_at) return json({ fetched_at: null, last_error: data?.last_error ?? null, reviews, notes });
      const since = Number(b.since ?? 0);
      if (since && Date.parse(data.fetched_at) <= since) return json({ fetched_at: data.fetched_at, unchanged: true, reviews, notes });
      return json({ ...data, rows: list.filter((a) => Array.isArray(a.row)).map((a) => a.row), reviews, notes });
    }
    // 1218.687：寄样跟踪列表（达人建联页「寄样跟踪」TAB）：已批的单，近 N 天有过动静（申请 / 审核 / 状态变化）
    if (kind === "samples_track_list") {
      const days = Math.min(400, Math.max(1, Number(b.days ?? 60))); // 400：日期范围「今年」最多 366 天
      const since = new Date(Date.now() - days * 86400_000).toISOString();
      const TRACK_ST = ["AWAITING_SHIPMENT", "APPROVED", "SHIPPED", "CONTENT_PENDING", "COMPLETED", "UNFULFILL_CANCELLED", "UNFULFILLABLE_CANCELLED",
        "SELLER_NOT_SHIP_CANCELLED", "OPS_COMPLETED", "OPS_FAILED", "OPS_CANCELLED"];
      // 1219.702：PostgREST 单次最多回 1000 行（.limit(5000) 不生效，12-19 页面「全部 1000」被截断）→ 按 1000 一页翻到底，上限 20000
      const TRACK_CAP = 20000;
      const trackQ = async (cols: string) => {
        const all: unknown[] = [];
        for (let from = 0; from < TRACK_CAP; from += 1000) {
          const { data, error } = await admin().from("sample_applications").select(cols)
            .in("status", TRACK_ST).or(`created_at.gte.${since},reviewed_at.gte.${since},status_time.gte.${since}`)
            .order("status_time", { ascending: false, nullsFirst: false }).order("application_id").range(from, from + 999);
          if (error) return { data: null, error };
          all.push(...(data ?? []));
          if ((data ?? []).length < 1000) break;
        }
        return { data: all, error: null };
      };
      const TRACK_COLS = "application_id,shop_id,status,status_time,shipped_at,delivered_at,created_at,creator_handle,creator_nickname,product_id,product_title,sku_id,sku_name,order_id,tracking_number,shipment_deadline,fulfillment_status,review_result,reviewed_by,reviewed_at,review_via";
      const [withNote, { data: shops }, { data: syncs }] = await Promise.all([
        trackQ(`${TRACK_COLS},note,note_by,note_at`), // 1218.690 申样备注（审核页写，这里只读）；备注 SQL 未执行时退回不带备注
        admin().from("tts_shops").select("shop_id,shop_cipher,shop_name,region,access_token,app_code"),
        admin().from("sample_review_cache").select("shop_id,track_at,track_error"),
      ]);
      // 1222：订单时间 SQL（20261222140000）未执行时去掉 shipped_at / delivered_at 重读；备注 SQL 未执行时再去掉备注
      const OLD_COLS = TRACK_COLS.replace("shipped_at,delivered_at,", "");
      let res = withNote;
      if (res.error && /shipped_at|delivered_at/.test(res.error.message)) res = await trackQ(`${OLD_COLS},note,note_by,note_at`);
      if (res.error && /note/.test(res.error.message)) res = await trackQ(/shipped_at|delivered_at/.test(withNote.error?.message ?? "") ? OLD_COLS : TRACK_COLS);
      const { data, error } = res;
      if (error) throw new Error(`读寄样跟踪失败：${error.message}`);
      type R = { shop_id: string; sku_id: string | null; creator_handle: string | null } & Record<string, unknown>;
      const rows = (data ?? []) as unknown as R[];
      const siteBy = new Map(((shops ?? []) as Shop[]).map((x) => [x.shop_id, siteOfShop(x) || x.shop_name || x.shop_id]));
      const skuIds = [...new Set(rows.map((r) => r.sku_id ?? "").filter(Boolean))];
      const skuMap = new Map<string, string>();
      for (let i = 0; i < skuIds.length; i += 500) {
        const { data: m } = await admin().from("sku_product_map").select("sku_id,merchant_sku").in("sku_id", skuIds.slice(i, i + 500));
        for (const x of (m ?? []) as { sku_id: string; merchant_sku: string }[]) if (x.merchant_sku) skuMap.set(x.sku_id, x.merchant_sku);
      }
      // 归因 BD：当前归属表，用户名匹配，同站点池（PH 系 = PH/PH2/PHL）
      const handles = [...new Set(rows.map((r) => r.creator_handle ?? "").filter(Boolean))];
      const own = new Map<string, { bd: string; last: string }>();
      for (let i = 0; i < handles.length; i += 300) {
        const { data: o } = await admin().from("creator_ownership").select("match_key,owner_bd,country,owner_last_register_date")
          .eq("key_type", "HANDLE").in("match_key", handles.slice(i, i + 300)).limit(5000);
        for (const x of (o ?? []) as { match_key: string; owner_bd: string; country: string; owner_last_register_date: string | null }[]) {
          const pool = x.country.startsWith("PH") ? "PH" : x.country;
          const k = `${pool}|${x.match_key}`, last = x.owner_last_register_date ?? "";
          const prev = own.get(k);
          if (prev && prev.last >= last) continue;
          own.set(k, { bd: x.owner_bd, last });
        }
      }
      const out = rows.map((r) => {
        const site = siteBy.get(r.shop_id) ?? r.shop_id;
        const pool = String(site).startsWith("PH") ? "PH" : site;
        return { ...r, site, merchant_sku: skuMap.get(r.sku_id ?? "") ?? "", owner_bd: own.get(`${pool}|${r.creator_handle ?? ""}`)?.bd ?? "" };
      });
      const sync = Object.fromEntries(((syncs ?? []) as { shop_id: string; track_at: string | null; track_error: string | null }[])
        .map((x) => [siteBy.get(x.shop_id) ?? x.shop_id, { at: x.track_at, error: x.track_error }]));
      return json({ rows: out, capped: rows.length >= TRACK_CAP, sync, days });
    }
    // 1218.680：申样审核「出单 7/30 天」列，读达人出单数据（co_daily × co_vid），按用户名汇总
    if (kind === "samples_creator_gmv") {
      const handles = [...new Set((Array.isArray(b.handles) ? b.handles : []).map((h) => normHandle(String(h))).filter(Boolean))].slice(0, 3000);
      if (!handles.length) return json({ gmv: {} });
      const { data, error } = await admin().rpc("sample_creator_gmv", { p_handles: handles });
      if (error) throw new Error(`读达人出单失败：${error.message}`);
      return json({ gmv: data ?? {} });
    }
    const shop = await loadShop(b.shop_id);
    if (kind === "sync") {
      // month：补 SYNC_FROM 之前的历史月份（财务面板，1224.761）
      const month = b.month === undefined ? "" : String(b.month);
      if (month && (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || month >= SYNC_FROM.slice(0, 7))) bad("month 只能是 2026-08 之前的 YYYY-MM");
      if (b.part === "orders") return json(await syncOrders(shop, started, month));
      if (b.part === "finance") return json(await syncFinance(shop, started, month));
      bad("sync 的 part 只能是 orders / finance");
    }
    if (kind === "orders") return json(await exportOrders(shop, b, started));
    if (kind === "finance") return json(await exportFinance(shop, b, started));
    if (kind === "products") return json(await exportProducts(shop, b, started));
    if (kind === "affiliate") return json(await exportAffiliate(shop, b, started));
    if (kind === "samples") {
      const c = await exportSamples(shop, b, started);
      // 页面「重新读取」带 cache_run（只缓存默认的待审 PENDING 全量读取）：边读边写服务器缓存，读完替换
      const run = String(b.cache_run ?? "");
      if (run.startsWith("manual:") && !b.lite && String(b.status ?? "PENDING") === "PENDING") {
        const fatal = fatalSampleErr(c);
        try {
          if (fatal) await admin().rpc("sample_cache_fail", { p_shop: shop.shop_id, p_error: fatal });
          else if (await cacheAppend(shop.shop_id, run, !b.cursor, c) && !c.next_cursor) await resolveStale(shop, run);
        } catch (e) { c.errors.push((e as Error).message); }
      }
      return json(c);
    }
    bad("kind 只能是 orders / finance / products / affiliate / samples / sync / activity_get / activity_set / samples_cache_get / samples_cache_step / samples_creator_gmv / samples_track_list");
  } catch (error) {
    const status = (error as Error & { status?: number }).status ?? 400;
    return json({ error: (error as Error).message }, status);
  }
});
